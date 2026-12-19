"""One local, explicitly opened stage for successive Hermes window commands."""

import argparse
from contextlib import contextmanager
import json
import math
import os
from pathlib import Path
from statistics import median
import time
from uuid import uuid4


DEFAULT_MINUTES = 15
MAX_MINUTES = 120
TIME_LIMITS = {'timing': 420, 'trace': 300, 'check': 420}


@contextmanager
def writer(folder):
    # Separate from release ownership. Keep the handle for the entire run,
    # including cleanup. A second launcher fails immediately; status can read.
    import msvcrt
    folder.mkdir(parents=True, exist_ok=True)
    if folder.resolve() != folder:
        raise ValueError('Refusing a redirected performance directory.')
    with (folder / 'writer.lock').open('a+b') as handle:
        handle.seek(0)
        try:
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as error:
            raise ValueError('Performance stage busy. Read status; do not start another run.') from error
        try:
            yield
        finally:
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)


def read_stage(folder):
    try:
        data = (folder / 'stage.json').read_text(encoding='utf-8')
    except FileNotFoundError:
        return None
    stage = json.loads(data)
    if (not isinstance(stage, dict) or stage.get('schema') != 1
            or not isinstance(stage.get('runs'), list) or not isinstance(stage.get('started'), (int, float))
            or not math.isfinite(stage['started'])):
        raise ValueError('Invalid performance stage. Inspect the saved data.')
    return stage


def save(folder, stage, name='stage.json'):
    pending = folder / (uuid4().hex + '.tmp')
    try:
        with pending.open('x', encoding='utf-8') as stream:
            json.dump(stage, stream, ensure_ascii=False, indent=2, allow_nan=False)
        os.replace(pending, folder / name)
    finally:
        pending.unlink(missing_ok=True)


def remaining(stage, now):
    minutes = stage.get('minutes', DEFAULT_MINUTES)
    if type(minutes) is not int or not 1 <= minutes <= MAX_MINUTES:
        raise ValueError('Invalid stage duration. Inspect the saved data.')
    elapsed = now - stage['started']
    return max(0, minutes * 60 - elapsed) if elapsed >= 0 else 0


def budget(stage, now):
    left = 0 if 'summary' in stage else int(remaining(stage, now))
    result = dict(minutes=stage.get('minutes', DEFAULT_MINUTES), remainingSeconds=left)
    if stage['runs'] and 'summary' not in stage:
        last = stage['runs'][-1]
        if (last['mode'] == 'timing' and last.get('decision') in (None, 'retry')
                and last.get('samples') == 3 and last.get('exit') == 0
                and sum(r['mode'] == 'timing' for r in stage['runs']) == 1):
            result['timingSeconds'] = min(left, max(0, int(last['started'] + TIME_LIMITS['timing'] - now)))
    return result


def show(stage):
    if not stage:
        print('No stage. Start with begin "action, hypothesis, metric".')
        return
    print(json.dumps(dict(stage, **budget(stage, time.time())), ensure_ascii=False))


def require_active(stage, *, closing=False):
    if not stage or 'summary' in stage:
        raise ValueError('No open stage. Use begin "action, hypothesis, metric" first.')
    if (stage.get('owner', owner()) != owner()
            and not (closing and not remaining(stage, time.time()))):
        raise ValueError('Stage belongs to another chat. Read status before taking any action.')


def owner():
    return os.environ.get('CODEX_THREAD_ID') or 'local'


def from_summary(filename, metric):
    """Read the three scored values, excluding warmup and the stock Hermes series."""
    data = json.loads(Path(filename).read_text(encoding='utf-8-sig'))
    try:
        series = data[metric]['series']
        groups = [series[f'{key}-{i}']['values'] for i in (1, 2) for key in ('reference', 'candidate')]
        if any(not isinstance(row, list) or len(row) != 3
               or any(type(x) not in (int, float) for x in row) for row in groups):
            raise ValueError('Expected three numeric values per variant and order.')
    except (KeyError, TypeError) as error:
        raise ValueError('Incomplete series or unknown metric in summary.') from error
    return [groups[0] + groups[1], groups[2] + groups[3]]


def require_gain(orders):
    # Three baseline samples, then three candidate samples, for each order.
    if len(orders) != 2:
        raise ValueError('Pass requires two --order groups: before x3, after x3 (milliseconds).')
    for row in orders:
        if not all(math.isfinite(x) and x >= 0 for x in row):
            raise ValueError('Expected finite non-negative times.')
        before, after = row[:3], row[3:]
        a, b = median(before), median(after)
        threshold = min(a - 2, a * 0.9)
        if max(after) >= min(before) or b >= threshold or math.isclose(b, threshold, abs_tol=1e-10):
            raise ValueError('Gain not confirmed in both orders. Close or recheck only the disputed action.')


def record(stage, decision, note, orders, now):
    require_active(stage, closing=decision == 'close')
    if decision == 'close':
        stage.update(summary=note, closed=now)
        return
    runs = stage['runs']
    if not runs or 'decision' in runs[-1]:
        raise ValueError('There is no result awaiting a decision.')
    last = runs[-1]
    if last.get('exit') != 0 or not remaining(stage, now):
        raise ValueError('Failed, interrupted or expired stage. Record close with findings.')
    timing = [r for r in runs if r['mode'] == 'timing']
    if last['mode'] == 'timing' and any(r.get('samples') != 3 for r in timing):
        raise ValueError('Each comparison needs three samples per order. Record close.')
    if decision == 'retry':
        if (last['mode'] != 'timing' or len(timing) != 1
                or now >= last['started'] + TIME_LIMITS['timing']):
            raise ValueError('No recheck left. Record close with findings.')
    elif last['mode'] == 'timing':
        require_gain(orders)
        last['orders'] = orders
    last.update(decision=decision, note=note)


def control(folder, argv):
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest='action', required=True)
    subs.add_parser('status')
    begin = subs.add_parser('begin')
    begin.add_argument('goal')
    begin.add_argument('--minutes', type=int, default=DEFAULT_MINUTES,
                       help=f'1..{MAX_MINUTES}, default {DEFAULT_MINUTES}. Window deadlines stay unchanged.')
    note = subs.add_parser('record')
    note.add_argument('decision', choices=('pass', 'retry', 'close'))
    note.add_argument('note')
    evidence = note.add_mutually_exclusive_group()
    evidence.add_argument('--order', action='append', nargs=6, type=float, default=[])
    evidence.add_argument('--summary', nargs=2, metavar=('FILE', 'METRIC'))
    args = parser.parse_args(argv)
    if args.action == 'status':
        show(read_stage(folder))
        return
    with writer(folder):
        stage = read_stage(folder)
        now = time.time()
        if args.action == 'begin':
            if stage and 'summary' not in stage:
                raise ValueError('Stage already open. Inspect status and finish the current stage.')
            if not args.goal.strip():
                raise ValueError('Specify the action and what should improve.')
            if not 1 <= args.minutes <= MAX_MINUTES:
                raise ValueError(f'Stage length must be 1..{MAX_MINUTES} minutes.')
            stage = dict(schema=1, owner=owner(), goal=args.goal, minutes=args.minutes, started=now, runs=[])
        else:
            if not args.note.strip():
                raise ValueError('Record the result and the reason for the next step.')
            orders = args.order
            if args.summary:
                # Save the source even on a disputed comparison. Only pass scores it.
                evidence = from_summary(*args.summary)
                run = next((r for r in reversed((stage or {}).get('runs', []))
                            if r['mode'] == 'timing' and r.get('exit') == 0), None)
                if not run or run.get('source', args.summary) != args.summary:
                    raise ValueError('No completed comparison or a different summary is already recorded.')
                if args.decision == 'pass':
                    orders = evidence
            if orders and (args.decision != 'pass' or not stage or not stage['runs']
                           or stage['runs'][-1]['mode'] != 'timing'):
                raise ValueError('Measurements are only accepted for a timing pass.')
            record(stage, args.decision, args.note, orders, now)
            if args.summary:
                run['source'] = args.summary
            if args.decision == 'close':
                save(folder, stage, f"stage-{int(stage['started'] * 1000)}-{uuid4().hex[:8]}.json")
        save(folder, stage)
        show(stage)


def reserve(stage, mode, requested, now, samples, need=1):
    require_active(stage)
    runs = stage['runs']
    if runs and 'decision' not in runs[-1]:
        raise ValueError('Previous run has no decision. Read status and record the result.')
    retry = bool(runs and runs[-1]['decision'] == 'retry')
    if retry and mode != 'timing':
        raise ValueError('Only a focused timing recheck is pending.')
    if retry and runs[-1].get('samples') != 3:
        raise ValueError('The original comparison is incomplete. Record close.')
    counts = [r['mode'] for r in runs]
    if mode == 'trace' and counts:
        raise ValueError('Trace is limited to one initial diagnostic.')
    if mode == 'timing' and not retry and ('timing' in counts or 'check' in counts):
        raise ValueError('No new comparison in this stage. Record close with findings.')
    if mode == 'check' and counts.count('check') >= 4:
        raise ValueError('Four functional checks used. Record close with findings.')
    budget = min(requested, remaining(stage, now))
    if retry:
        budget = min(budget, runs[-1]['started'] + TIME_LIMITS['timing'] - now)
    if budget < 1:
        raise ValueError('Time expired. Record close with findings.')
    if budget < need:
        raise ValueError(f'Need {need}s including preparation and cleanup, only {int(budget)}s available. No launch.')
    runs.append(dict(mode=mode, started=now, limit=int(budget), samples=samples))
    return int(budget)
