"""Exercise the local performance budget with test processes in place of Hermes."""

import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import performance_stage as stage


class StageTests(unittest.TestCase):
    def test_saved_budget_legacy_and_invalid(self):
        s = dict(started=0, runs=[])
        self.assertEqual(stage.remaining(s, 1), 899)
        for value in (0, 121, '30', True, 2.5):
            with self.subTest(value=value), self.assertRaises(ValueError):
                stage.remaining(dict(s, minutes=value), 0)
        s['minutes'] = 30
        self.assertEqual(stage.remaining(s, 901), 899)
        self.assertEqual(stage.remaining(s, -1), 0)
        self.assertEqual(stage.reserve(s, 'timing', 420, 1000, 3), 420)
        s['runs'][0]['exit'] = 0
        stage.record(s, 'retry', 'overlap', [], 1250)
        self.assertEqual(stage.budget(s, 1368.828)['timingSeconds'], 51)
        with self.assertRaisesRegex(ValueError, '55s'):
            stage.reserve(s, 'timing', 420, 1368.828, 3, 55)
        self.assertEqual(len(s['runs']), 1)

    def test_strict_gain_in_both_orders(self):
        first = [35.5, 35.7, 42.4, 20.2, 21.1, 32.5]
        second = [37.3, 37.9, 38.2, 30.3, 31.6, 32.5]
        stage.require_gain([first, second])
        for orders in ([first], [first, second[3:] + second[:3]],
                       [first, [100, 100, 100, 90, 90, 90]],
                       [first, [10, 10, 10, 8, 8, 8]],
                       [first, [80, 90, 100, 50, 60, 80]],
                       [first, [80, 90, 100, 50, 60, float('nan')]]):
            with self.subTest(orders=orders), self.assertRaises(ValueError):
                stage.require_gain(orders)

    def test_one_recheck_uses_the_original_deadline(self):
        s = dict(started=0, runs=[])
        self.assertEqual(stage.reserve(s, 'timing', 420, 100, 3), 420)
        s['runs'][-1]['exit'] = 0
        stage.record(s, 'retry', 'overlap', [], 405)
        with self.assertRaises(ValueError):
            stage.reserve(s, 'check', 420, 409, None)
        self.assertEqual(stage.reserve(s, 'timing', 420, 410, 3), 110)
        s['runs'][-1]['exit'] = 0
        with self.assertRaises(ValueError):
            stage.record(s, 'retry', 'again', [], 445)

    def test_incomplete_comparison_cannot_offer_a_retry_or_pass(self):
        orders = [[51, 52, 53, 30, 31, 32]] * 2
        for count in (1, 2):
            with self.subTest(samples=count):
                s = dict(started=0, runs=[])
                stage.reserve(s, 'timing', 420, 10, count)
                s['runs'][-1]['exit'] = 0
                self.assertNotIn('timingSeconds', stage.budget(s, 15))
                for decision in ('pass', 'retry'):
                    with self.assertRaisesRegex(ValueError, 'three samples'):
                        stage.record(s, decision, 'incomplete', orders, 20)
                # An older stage file may already contain an invalid retry.
                s['runs'][-1]['decision'] = 'retry'
                with self.assertRaisesRegex(ValueError, 'incomplete'):
                    stage.reserve(s, 'timing', 420, 25, 3)
                stage.record(s, 'close', 'incomplete', [], 30)

    def test_partial_retry_cannot_reuse_first_series_for_a_pass(self):
        orders = [[51, 52, 53, 30, 31, 32]] * 2
        for count in (1, 2, 3):
            with self.subTest(samples=count):
                s = dict(started=0, runs=[])
                stage.reserve(s, 'timing', 420, 10, 3)
                self.assertNotIn('timingSeconds', stage.budget(s, 11))
                s['runs'][-1]['exit'] = 0
                stage.record(s, 'retry', 'disputed', [], 20)
                stage.reserve(s, 'timing', 420, 25, count)
                s['runs'][-1]['exit'] = 0
                if count == 3:
                    stage.record(s, 'pass', 'complete', orders, 35)
                else:
                    with self.assertRaisesRegex(ValueError, 'three samples'):
                        stage.record(s, 'pass', 'incomplete', orders, 35)
                    self.assertNotIn('decision', s['runs'][-1])
                    stage.record(s, 'close', 'incomplete', [], 40)

    def test_expiry_counts_analysis_and_all_modes(self):
        s = dict(started=1, runs=[])
        self.assertEqual(stage.reserve(s, 'trace', 300, 10, 1), 300)
        s['runs'][-1]['exit'] = 0
        stage.record(s, 'pass', 'trace isolated', [], 400)
        with self.assertRaises(ValueError):
            stage.reserve(s, 'trace', 300, 401, 1)
        self.assertEqual(stage.reserve(s, 'timing', 420, 853, 3), 48)
        s['runs'][-1]['exit'] = 0
        with self.assertRaises(ValueError):
            stage.record(s, 'retry', 'disputed', [], 901)
        stage.record(s, 'close', 'time up', [], 902)

    def test_an_unfinished_launch_never_resets_the_clock(self):
        s = dict(started=0, runs=[])
        stage.reserve(s, 'timing', 420, 10, 3)
        with self.assertRaises(ValueError):
            stage.record(s, 'retry', 'disputed', [], 25)
        with self.assertRaises(ValueError):
            stage.reserve(s, 'timing', 420, 30, 3)
        stage.record(s, 'close', 'interrupted', [], 31)
        with self.assertRaises(ValueError):
            stage.reserve(s, 'check', 420, 32, None)

    def test_limit_independent_functional_checks(self):
        s = dict(started=0, runs=[])
        for i in range(4):
            stage.reserve(s, 'check', 420, i * 30, None)
            s['runs'][-1]['exit'] = 0
            stage.record(s, 'pass', 'checked', [], i * 30 + 15)
        with self.assertRaises(ValueError):
            stage.reserve(s, 'check', 420, 120, None)


@unittest.skipUnless(os.name == 'nt', 'The performance runner uses Windows jobs')
class PerformanceRunnerTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix='hcv-performance-test-')))
        self.temp = root / 'temp'
        self.temp.mkdir()
        self.env = dict(os.environ, TEMP=str(self.temp), TMP=str(self.temp), TMPDIR=str(self.temp))
        self.env.pop('HCV_END_MS', None)
        # Never charge a real experiment or change its on-disk status.
        self.runner = root / 'scripts' / 'run_performance.py'
        self.runner.parent.mkdir()
        for name in (self.runner.name, 'performance_stage.py', 'release_queue_live_job.py'):
            shutil.copyfile(ROOT / 'scripts' / name, self.runner.parent / name)
        self.folder = root / '.local' / 'performance-stages'
        self.control('begin', 'test stage')

    def control(self, *args, expected=0):
        result = subprocess.run(
            [sys.executable, '-B', '-X', 'utf8', str(self.runner), *args],
            cwd=ROOT, env=self.env, capture_output=True, encoding='utf-8', timeout=6)
        self.assertEqual(result.returncode, expected, result.stderr)
        return result.stdout

    def invoke(self, mode, *options, program='import sys; print(sys.argv[1])', count='{samples}'):
        return subprocess.run(
            [sys.executable, '-B', '-X', 'utf8', str(self.runner), mode, *options, '--',
             sys.executable, '-u', '-c', textwrap.dedent(program), count],
            cwd=ROOT, env=self.env, capture_output=True, encoding='utf-8', timeout=12,
        )

    def test_sample_defaults_and_overrides(self):
        for mode, options, expected in (
            ('timing', [], 3), ('trace', [], 1), ('timing', ['--samples', '2'], 2),
        ):
            with self.subTest(mode=mode, options=options):
                result = self.invoke(mode, *options)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(str(expected), result.stdout.splitlines())
                self.control('record', 'close', 'sample count tested')
                self.control('begin', 'next count')
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_length_survives_restart_and_owner_is_protected(self):
        self.control('record', 'close', 'default')
        for bad in ('0', '-1', '121', '1.5'):
            self.control('begin', 'bad', '--minutes', bad, expected=2)
        self.control('begin', '--minutes', '30', 'extended')
        s = stage.read_stage(self.folder)
        s['started'] -= 901
        stage.save(self.folder, s)
        self.env['CODEX_THREAD_ID'] = 'another-window'
        self.assertGreater(json.loads(self.control('status'))['remainingSeconds'], 880)
        self.control('record', 'close', 'take over', expected=2)
        self.control('begin', 'reset', '--minutes', '120', expected=2)
        self.assertEqual(stage.read_stage(self.folder), s)

    def test_recheck_needs_an_estimate_and_reuses_the_cpu_class(self):
        program = """
            import ctypes as c
            mask = c.c_size_t()
            assert c.WinDLL('kernel32').GetProcessAffinityMask(c.c_void_p(-1), c.byref(mask), c.byref(c.c_size_t()))
            print('child', mask.value)
        """
        first = self.invoke('timing', '--same-cores', '--need-seconds', '1', program=program)
        self.assertEqual(first.returncode, 0, first.stderr)
        mask = stage.read_stage(self.folder)['runs'][0]['cpuMask']
        self.assertIn(f'child {mask}', first.stdout)
        self.control('record', 'retry', 'overlap')
        for args in ([], ['--need-seconds', '420']):
            result = self.invoke('timing', *args, program=program)
            self.assertEqual(result.returncode, 2)
            self.assertNotIn('child', result.stdout)
        self.assertEqual(len(stage.read_stage(self.folder)['runs']), 1)
        second = self.invoke('timing', '--need-seconds', '1', program=program)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertIn(f'child {mask}', second.stdout)

    def test_inherited_deadline_blocks_launch_before_reservation(self):
        self.env['HCV_END_MS'] = str(int((time.time() + 30) * 1000))
        before = (self.folder/'stage.json').read_bytes()
        result = self.invoke('timing', '--need-seconds', '55', program='print("started child")')
        self.assertEqual(result.returncode, 2)
        self.assertIn('Need 55s', result.stderr)
        self.assertNotIn('started child', result.stdout)
        self.assertEqual((self.folder/'stage.json').read_bytes(), before)

    def test_status_and_gate_between_processes(self):
        self.control('begin', 'reset', expected=2)
        self.assertEqual(self.invoke('timing').returncode, 0)
        status = json.loads(self.control('status'))
        self.assertEqual(status['runs'][0]['exit'], 0)
        self.assertLessEqual(status['remainingSeconds'], 900)
        self.assertEqual(self.invoke('timing').returncode, 2)
        self.control('record', 'pass', 'missing measurements', expected=2)
        row = ['--order', '50', '48', '49', '31', '32', '33']
        self.control('record', 'pass', 'visible gain', *row, *row)
        self.assertEqual(self.invoke('timing').returncode, 2)
        self.control('check', '--', sys.executable, '-c', 'print("ok")')
        self.control('record', 'close', 'verified')
        self.assertEqual(self.invoke('trace').returncode, 2)
        self.assertEqual(len(list(self.folder.glob('stage-*.json'))), 1)
        self.control('begin', 'next action')
        self.assertEqual(json.loads(self.control('status'))['runs'], [])

    def test_locked_stage_can_be_read_but_not_started_twice(self):
        with stage.writer(self.folder):
            self.assertEqual(json.loads(self.control('status'))['runs'], [])
            result = self.invoke('trace', program='print("started child")')
            self.assertEqual(result.returncode, 2)
            self.assertIn('busy', result.stderr)
            self.assertNotIn('started child', result.stdout)

    def test_uses_only_complete_measured_orders_from_the_summary(self):
        self.assertEqual(self.invoke('timing').returncode, 0)
        path = self.temp / 'summary.json'
        series = {f'{name}-{order}': dict(warmup=3000, values=values)
                  for name, values in [('reference', [37, 39, 38]), ('candidate', [30, 31, 32])]
                  for order in (1, 2)}
        args = ('record', 'pass', 'input check', '--summary', str(path), 'send/glyphMs')
        for values, expected in (([29, 30], 2), ([45, 44, 43], 2), ([30, 31, 32], 0)):
            series['candidate-2']['values'] = values
            path.write_text(json.dumps({'send/glyphMs': {'series': series}}), encoding='utf-8')
            self.control(*args, expected=expected)
        saved = json.loads(self.control('status'))['runs'][-1]
        self.assertEqual(saved['orders'][1], [37, 39, 38, 30, 31, 32])

    def test_other_chat_cannot_take_active_stage_or_reset_its_timer(self):
        self.env['CODEX_THREAD_ID'] = 'another-window'
        self.assertEqual(self.invoke('trace').returncode, 2)
        self.control('record', 'close', 'reset', expected=2)
        self.assertEqual(json.loads(self.control('status'))['runs'], [])

    def test_disputed_comparison_keeps_source_without_approval(self):
        path = self.temp / 'summary-switch.json'
        data = {f'{name}-{order}': dict(values=[99, 100, 101])
                for name in ('reference', 'candidate') for order in (1, 2)}
        path.write_text(json.dumps({'long/fullMs': {'series': data}}), encoding='utf-8')
        src = ['--summary', str(path), 'long/fullMs']
        self.control('record', 'close', 'no timing yet', *src, expected=2)
        self.assertEqual(self.invoke('timing').returncode, 0)
        self.control('record', 'pass', 'overlap', *src, expected=2)
        self.control('record', 'retry', 'overlap', *src)
        self.assertEqual(self.invoke('timing', '--need-seconds', '1', program='raise SystemExit(1)').returncode, 1)
        closed = json.loads(self.control('record', 'close', 'failed retry', *src))
        main, retry = closed['runs']
        self.assertEqual(main['source'], src[1:])
        self.assertEqual(main['decision'], 'retry')
        self.assertNotIn('orders', main)
        self.assertNotIn('source', retry)

    def test_expired_stage_prevents_child_launch(self):
        s = stage.read_stage(self.folder)
        s['started'] = time.time() - 901
        stage.save(self.folder, s)
        result = self.invoke('timing', program='print("started child")')
        self.assertEqual(result.returncode, 2)
        self.assertNotIn('started child', result.stdout)
        self.control('begin', 'reset', expected=2)
        self.control('record', 'close', 'expired')

    def test_limit_rejected_before_launch(self):
        for mode, options, count in (
            ('trace', ['--same-cores'], '{samples}'),
            ('timing', ['--need-seconds', '0'], '{samples}'),
            ('timing', ['--need-seconds', '56', '--max-seconds', '55'], '{samples}'),
            ('timing', ['--samples', '10'], '{samples}'),
            ('trace', ['--samples', '2'], '{samples}'),
            ('timing', ['--max-seconds', '421'], '{samples}'),
            ('trace', ['--max-seconds', '301'], '{samples}'),
            ('timing', [], '10'),
        ):
            with self.subTest(mode=mode, options=options, count=count):
                result = self.invoke(mode, *options, program='print("started child")', count=count)
                self.assertEqual(result.returncode, 2)
                self.assertNotIn('started child', result.stdout)
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_reports_failed_command(self):
        result = self.invoke('timing', program='raise SystemExit(17)')
        self.assertEqual(result.returncode, 17, result.stderr)
        self.control('record', 'retry', 'again', expected=2)
        self.control('record', 'pass', 'ignore', expected=2)
        self.assertEqual(self.invoke('trace').returncode, 2)
        self.control('record', 'close', 'failed')
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_decodes_both_unicode_and_windows_output(self):
        result = self.invoke('timing', program=r"""
            import ctypes
            import sys

            codepage = f'cp{ctypes.windll.kernel32.GetOEMCP()}'
            legacy = next(s for s in ('\u00e9', '\u0413', '\u4e2d', '\u3042', '\ud55c')
                          if s.encode(codepage, 'ignore'))
            sys.stdout.buffer.write(('legacy ' + legacy + '\n').encode(codepage))
            sys.stdout.buffer.write('unicode \u0420\u0430\u0431\u043e\u0447\u0438\u0439\n'.encode('utf-8'))
            sys.stdout.buffer.write(('expected ' + legacy + '\n').encode('utf-8'))
        """)
        self.assertEqual(result.returncode, 0, result.stderr)
        lines = result.stdout.splitlines()
        expected = next(line.removeprefix('expected ') for line in lines if line.startswith('expected '))
        self.assertIn(f'legacy {expected}', lines)
        self.assertIn('unicode Рабочий', lines)

    def test_profile_left_by_success_is_reported_as_failure(self):
        result = self.invoke('timing', program="""
            from pathlib import Path
            import tempfile
            Path(tempfile.gettempdir(), 'nested', 'hermes-e2e-example').mkdir(parents=True)
        """)
        self.assertEqual(result.returncode, 2)
        self.assertIn('exited without removing its Hermes profile', result.stderr)
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_deadline_kills_descendants_and_keeps_other_files(self):
        sentinel = self.temp / 'keep.txt'
        sentinel.write_text('keep', encoding='utf-8')
        result = self.invoke('timing', '--max-seconds', '2', program="""
            from pathlib import Path
            import subprocess
            import sys
            import tempfile
            import time

            Path(tempfile.gettempdir(), 'hermes-e2e-example').mkdir()
            subprocess.Popen([sys.executable, '-u', '-c',
                'import os, time; print("child pid:", os.getpid()); time.sleep(30)'])
            time.sleep(30)
        """)
        self.assertEqual(result.returncode, 124, result.stderr)
        self.assertIn('run is incomplete', result.stderr)
        self.control('record', 'retry', 'reset', expected=2)
        match = re.search(r'child pid: (\d+)', result.stdout)
        self.assertIsNotNone(match, result.stdout)

        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.OpenProcess.argtypes = wintypes.DWORD, wintypes.BOOL, wintypes.DWORD
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.WaitForSingleObject.argtypes = wintypes.HANDLE, wintypes.DWORD
        kernel.WaitForSingleObject.restype = wintypes.DWORD
        kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
        kernel.CloseHandle.restype = wintypes.BOOL
        handle = kernel.OpenProcess(0x00100000, False, int(match[1]))
        if handle:
            try:
                self.assertEqual(kernel.WaitForSingleObject(handle, 1000), 0)
            finally:
                kernel.CloseHandle(handle)
        else:
            self.assertEqual(ctypes.get_last_error(), 87)  # ERROR_INVALID_PARAMETER: PID is gone.
        self.assertEqual(list(self.temp.iterdir()), [sentinel])
        self.assertEqual(sentinel.read_text(encoding='utf-8'), 'keep')


if __name__ == '__main__':
    unittest.main(verbosity=2)
