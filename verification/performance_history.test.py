"""Run with python -X utf8 -B verification/performance_history.test.py. No GUI."""
from contextlib import redirect_stdout
import hashlib
from io import StringIO
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import performance_history as history


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.data = history.read_history()
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_correct_pairings_without_unmeasured_actions(self):
        old = history.lookup(self.data, '0.15.141')
        recent = history.lookup(self.data, '0.15.144')
        candidate = history.lookup(self.data, '0.15.145')

        def results(info):
            return {(run['date'], row['metric']): (run, row)
                    for run in info['series'] for row in run['metrics']}

        early, row = results(old)['2026-12-01', 'long/ms']
        self.assertEqual((row['pluginMs'], row['pluginP95Ms']), (1407.95, 1882.4))
        navigation, row = results(recent)['2026-12-14', 'long/ms']
        self.assertNotEqual(early['desktopRendererSha256'], navigation['desktopRendererSha256'])
        self.assertEqual((navigation['warmPerMode'], len(navigation['metrics'])), (6, 7))
        self.assertEqual((row['stockMs'], row['pluginMs'], row['extraMs']), (154.2, 451.45, 297.25))
        self.assertNotIn('pluginP95Ms', row)
        stream, row = results(recent)['2026-12-14', 'enterToUser']
        self.assertEqual((stream['warmPerMode'], row['stockMs'], row['pluginMs']), (80, 90.45, 213.55))
        self.assertEqual(results(candidate)['2026-12-14', 'enterToUser'][1]['pluginMs'], 208.15)
        self.assertNotIn(('2026-12-14', 'long/ms'), results(candidate))

    def test_current_selection_requires_matching_module_bytes(self):
        module = self.root / 'hermes/desktop-plugins/hermes-codex-visual/plugin.js'
        module.parent.mkdir(parents=True)
        marker = self.root / 'Hermes/plugin-files/data/hermes-codex-visual/loaded-version.json'
        marker.parent.mkdir(parents=True)
        marker.write_text('{"version":"0.15.141"}')
        self.data['builds']['0.15.144']['pluginSha256'] = hashlib.sha256(b'known').hexdigest()
        with patch.dict('os.environ', {'LOCALAPPDATA': str(self.root), 'APPDATA': str(self.root)}):
            self.assertFalse(history.lookup(self.data)['series'])
            module.write_bytes(b'unknown')
            self.assertFalse(history.lookup(self.data)['series'])
            module.write_bytes(b'known')
            result = history.lookup(self.data)
        self.assertEqual(result['version'], '0.15.144')
        self.assertEqual(result['lastLoaded'], '0.15.141')
        self.assertIn('не подтверждена', history.render(result))
        self.assertIn('исторические', history.render(result))

    def test_validation(self):
        path = self.root / 'data.json'
        for mutate in (
                lambda d: d['series'][0].update(warmPerMode=0),
                lambda d: d['series'][0]['metrics']['long/ms'].pop('stock'),
                lambda d: d['series'][0]['metrics']['long/ms'].update(stock=-1),
                lambda d: d['builds']['0.15.141'].update(zipSha256='truncated'),
                lambda d: d['builds'].update({'0.16.0': d['builds']['0.15.141']})):
            data = history.read_history()
            mutate(data)
            path.write_text(json.dumps(data))
            with self.assertRaises((ValueError, KeyError)):
                history.read_history(path)
        path.write_text('{"schema":1,"schema":1}')
        with self.assertRaisesRegex(ValueError, 'Повтор'):
            history.read_history(path)

    def test_no_windows_or_automatic_retest(self):
        with patch('subprocess.Popen', side_effect=AssertionError('unexpected process')):
            for flags, code in ((['--check'], 0), (['--version', '0.15.144'], 0),
                                (['--version', '9.99.999'], 1)):
                out = StringIO()
                with redirect_stdout(out):
                    self.assertEqual(history.main([*flags, '--json']), code)
                self.assertIsInstance(json.loads(out.getvalue()), dict)


if __name__ == '__main__':
    unittest.main()
