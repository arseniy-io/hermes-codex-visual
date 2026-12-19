"""Read stored Hermes measurements. Append new verified series to docs/performance-baselines.json."""
import argparse
from datetime import date
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sys

REGISTRY = Path(__file__).resolve().parents[1] / 'docs' / 'performance-baselines.json'
TITLES = {
    'long/ms': 'Открытие длинного чата',
    'palette/ms': 'Поиск по Ctrl+K',
    'settings/ms': 'Настройки',
    'model/ms': 'Меню моделей',
    'effort/ms': 'Уровень рассуждения',
    'esc/ms': 'Возврат из «Сеансов» по Esc',
    'backdrop/ms': 'Возврат из «Сеансов» кликом по фону',
    'enterToComposer': 'Enter до очистки поля',
    'enterToUser': 'Enter до своего сообщения',
    'enterToFirstText': 'Enter до первого текста локального ответа',
    'afterClear': 'От очистки поля до своего сообщения',
}


def _unique(items):
    result = {}
    for key, value in items:
        if key in result:
            raise ValueError(f'Повтор ключа {key}')
        result[key] = value
    return result


def read_history(path=REGISTRY):
    data = json.loads(path.read_bytes(), object_pairs_hook=_unique)
    builds = data['builds']
    if data['schema'] != 1 or not builds or not data['series']:
        raise ValueError('Неизвестный формат или пустая история')
    hashes = set()
    for version, build in builds.items():
        plugin = build['pluginSha256']
        if not re.fullmatch(r'\d+\.\d+\.\d+', version) or plugin in hashes:
            raise ValueError(f'Неоднозначная сборка {version}')
        hashes.add(plugin)
        for sha in (plugin, build['zipSha256']):
            if not re.fullmatch('[a-f0-9]{64}', sha):
                raise ValueError(f'Неверный SHA-256 для {version}')
    versions = set()
    for run in data['series']:
        date.fromisoformat(run['date'])
        for key in ('desktopHostSha256', 'desktopRendererSha256', 'fixtureSha256'):
            if not re.fullmatch('[a-f0-9]{64}', run[key]):
                raise ValueError(f'Неверный {key}')
        if (type(run['warmPerMode']) is not int or run['warmPerMode'] < 1 or
                not run['desktop'] or not run['source'] or not run['metrics']):
            raise ValueError('Неполная серия')
        for key, p95 in run.get('p95', {}).items():
            if (run['warmPerMode'] < 20 or p95.keys() != run['metrics'][key].keys() or
                    any(type(v) not in (int, float) or not math.isfinite(v) or v < run['metrics'][key][k]
                        for k, v in p95.items())):
                raise ValueError(f'Ошибка p95 для {key}')
        for metric, scores in run['metrics'].items():
            participants = set(scores) - {'stock'}
            if (metric not in TITLES or 'stock' not in scores or not participants or
                    not participants.issubset(builds) or
                    any(type(v) not in (int, float) or not math.isfinite(v) or v < 0
                        for v in scores.values())):
                raise ValueError(f'Ошибка в замере {metric}')
            versions.update(participants)
    if versions != set(builds):
        raise ValueError('Есть сборки без замеров')
    return data


def _sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def desktop_hashes(dist):
    # Same asset order and byte representation as chat-stream-performance.spec-helper.mjs.
    assets = sorted('assets/' + p.name for p in (dist / 'assets').iterdir()
                    if p.is_file() and p.suffix in ('.js', '.mjs', '.css'))
    files = ['index.html', 'electron-preload.js', *assets]
    content = json.dumps([[name, _sha(dist / name)] for name in files],
                         ensure_ascii=False, separators=(',', ':')).encode()
    return _sha(dist / 'electron-main.mjs'), hashlib.sha256(content).hexdigest()


def lookup(data, version=None):
    info = {'selection': 'archive' if version else 'installed', 'series': []}
    environment = None
    if not version:
        local = os.environ.get('LOCALAPPDATA')
        root = Path(local) / 'hermes' if local else None
        if root:
            try:
                module = _sha(root / 'desktop-plugins/hermes-codex-visual/plugin.js')
            except OSError:
                module = None
            info['installedModuleSha256'] = module
            version = next((v for v, b in data['builds'].items() if b['pluginSha256'] == module), None)
        if version:
            try:
                marker = Path(os.environ['APPDATA']) / 'Hermes/plugin-files/data/hermes-codex-visual/loaded-version.json'
                info['lastLoaded'] = json.loads(marker.read_bytes())['version']
            except (OSError, KeyError, ValueError, TypeError):
                info['lastLoaded'] = None
            try:
                environment = desktop_hashes(root / 'hermes-agent/apps/desktop/dist')
            except OSError:
                pass
    info['version'] = version
    if version not in data['builds']:
        return info
    info.update(data['builds'][version])
    for run in sorted(data['series'], key=lambda row: row['date'], reverse=True):
        rows = [{'metric': key, 'action': TITLES[key], 'stockMs': row['stock'], 'pluginMs': row[version],
                 'extraMs': round(row[version] - row['stock'], 4)}
                for key, row in run['metrics'].items() if version in row]
        if rows:
            same = (environment == (run['desktopHostSha256'], run['desktopRendererSha256'])
                    if environment else None)
            saved = dict(run)
            tails = saved.pop('p95', {})
            for row in rows:
                if row['metric'] in tails:
                    scores = tails[row['metric']]
                    row.update(stockP95Ms=scores['stock'], pluginP95Ms=scores[version])
            info['series'].append({**saved, 'metrics': rows, 'desktopMatches': same})
    return info


def render(result):
    if not result['series']:
        return 'Нет сохранённых замеров для этой сборки. Новые тесты не запускались.'
    label = 'Установленный plugin.js' if result['selection'] == 'installed' else 'Архив'
    lines = [f"{label} {result['version']}. Сохранённые медианы в мс."]
    if result['selection'] == 'installed' and result['lastLoaded'] != result['version']:
        lines.append('Последняя загрузка этой версии в Desktop не подтверждена.')
    for run in result['series']:
        lines.append(f"\n{run['date']} · Desktop {run['desktop']} · {run['warmPerMode']} повторов на вариант")
        if result['selection'] == 'installed' and run['desktopMatches'] is not True:
            lines.append('Сборка Desktop отличается или недоступна. Только исторические данные.')
        lines.append('Без плагина | С плагином | Разница | Действие')
        for row in sorted(run['metrics'], key=lambda r: r['extraMs'], reverse=True):
            values = f"{row['stockMs']:11.2f} | {row['pluginMs']:10.2f} | {row['extraMs']:+7.2f}"
            lines.append(values.replace('.', ',') + ' | ' + row['action'])
        if run.get('note'):
            lines.append(run['note'])
        lines.append(run['source'])
    return '\n'.join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description='Сохранённые замеры без запуска Hermes')
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--version', help='Архивная версия, например 0.15.141')
    group.add_argument('--check', action='store_true', help='Проверить структуру справочника')
    parser.add_argument('--json', action='store_true', help='Вывести сводку и SHA-256 в JSON')
    args = parser.parse_args(argv)
    try:
        data = read_history()
        if args.check:
            value = {'builds': len(data['builds']), 'series': len(data['series'])}
            message = f"Сборок {value['builds']}, серий {value['series']}. Формат проверен."
        else:
            value = lookup(data, args.version)
            message = render(value)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        print(f'Невозможно прочитать справочник. {error}', file=sys.stderr)
        return 2
    print(json.dumps(value, ensure_ascii=False, indent=2) if args.json else message)
    return 0 if args.check or value['series'] else 1


if __name__ == '__main__':
    sys.exit(main())
