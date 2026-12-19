"""Bound a local Hermes performance experiment and its Windows process tree."""

import argparse
from contextlib import contextmanager
import ctypes
import os
from pathlib import Path
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import time

import performance_stage as stage
from release_queue_live_job import run


PROJECT = Path(__file__).resolve().parents[1]
STAGES = PROJECT / '.local' / 'performance-stages'
SAMPLE_LIMITS = {'timing': 3, 'trace': 1}


def parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__,
        usage='%(prog)s {begin,status,record,timing,trace,check} ...',
        epilog='Use begin "goal" [--minutes 30] first. After each run, record pass, retry or close.')
    parser.add_argument('mode', choices=stage.TIME_LIMITS)
    parser.add_argument('--samples', type=int, help='defaults to 3 for timing and 1 for trace')
    parser.add_argument('--max-seconds', type=int, help='up to 420s for timing/check or 300s for trace')
    parser.add_argument('--need-seconds', type=int, help='minimum time for all windows including setup and cleanup')
    parser.add_argument('--same-cores', action='store_true', help='timing only, use one CPU class for both orders')
    split = argv.index('--') if '--' in argv else len(argv)
    options = parser.parse_args(argv[:split])
    command = argv[split + 1:]
    if not command or command[0] == '{samples}':
        parser.error('pass the command after --')
    if options.mode == 'check':
        if options.samples is not None or '{samples}' in command:
            parser.error('check runs a single functional command without samples')
    else:
        if '{samples}' not in command[1:]:
            parser.error('pass {samples} where the runner accepts its count')
        limit = SAMPLE_LIMITS[options.mode]
        if options.samples is None:
            options.samples = limit
        if not 1 <= options.samples <= limit:
            parser.error(f'{options.mode} accepts 1 to {limit} samples per series')
    time_limit = stage.TIME_LIMITS[options.mode]
    if options.max_seconds is None:
        options.max_seconds = time_limit
    if not 1 <= options.max_seconds <= time_limit:
        parser.error(f'{options.mode} accepts --max-seconds between 1 and {time_limit}')
    if options.need_seconds is not None and not 1 <= options.need_seconds <= options.max_seconds:
        parser.error('--need-seconds must be positive and no larger than --max-seconds')
    if options.same_cores and options.mode != 'timing':
        parser.error('--same-cores applies to timing only')
    return options, [str(options.samples) if arg == '{samples}' else arg for arg in command]


@contextmanager
def same_cores(enabled, previous=None):
    """Only this launcher and its children. Never change affinity of an existing Hermes."""
    if not enabled:
        yield None
        return
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    info = getattr(kernel, 'GetSystemCpuSetInformation', None)
    if not info:
        raise ValueError('CPU classes unavailable on this system.')
    size = ctypes.c_uint32()
    info(None, 0, ctypes.byref(size), None, 0)
    data = ctypes.create_string_buffer(size.value)
    if not info(data, len(data), ctypes.byref(size), None, 0):
        raise ctypes.WinError(ctypes.get_last_error())
    proc = ctypes.c_void_p(-1)  # GetCurrentProcess pseudo-handle
    original, system = ctypes.c_size_t(), ctypes.c_size_t()
    if not kernel.GetProcessAffinityMask(proc, ctypes.byref(original), ctypes.byref(system)):
        raise ctypes.WinError(ctypes.get_last_error())
    offset, masks = 0, {}
    while offset < size.value:
        length, kind = struct.unpack_from('<II', data, offset)
        if length < 20 or offset + length > size.value:
            raise ValueError('Invalid CPU information.')
        if kind == 0:
            group, index, efficiency, flags = struct.unpack_from('<HB3xBB', data, offset + 12)
            if group:
                raise ValueError('Cannot pin this comparison across multiple processor groups.')
            if not flags & 2 and original.value & (1 << index):
                masks[efficiency] = masks.get(efficiency, 0) | (1 << index)
        offset += length
    if not masks or (previous is not None and previous != masks[max(masks)]):
        raise ValueError('No matching CPU class available for this comparison.')
    mask = ctypes.c_size_t(masks[max(masks)])
    if not kernel.SetProcessAffinityMask(proc, mask):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        yield mask.value
    finally:
        if not kernel.SetProcessAffinityMask(proc, original):
            raise ctypes.WinError(ctypes.get_last_error())


def directory_identity(path):
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode)
            or info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
            or not info.st_ino):
        raise OSError(f'Not a plain test directory: {path}')
    return info.st_dev, info.st_ino, getattr(info, 'st_birthtime_ns', info.st_ctime_ns)


def remove_scope(path, identity):
    # The job has closed. A process may still be releasing an open file.
    for attempt in range(3):
        if path.resolve(strict=True) != path or directory_identity(path) != identity:
            raise OSError(f'Test directory changed: {path}')
        try:
            shutil.rmtree(path)
        except PermissionError:
            if attempt == 2:
                raise
            time.sleep(0.2)
        else:
            if os.path.lexists(path):
                raise OSError(f'Test directory is still present: {path}')
            return


def replay_output(source, stream):
    source.seek(0)
    oem = f'cp{ctypes.windll.kernel32.GetOEMCP()}'
    for line in source:
        try:
            message = line.decode('utf-8')
        except UnicodeDecodeError:
            # PowerShell can use the Windows OEM code page when redirected.
            message = line.decode(oem, errors='replace')
        stream.write(message.replace('\r\n', '\n'))
    stream.flush()


def run_command(options, command, started):
    samples = f'{options.samples} per series, ' if options.samples else ''
    print(f'Performance {options.mode}: {samples}limit {options.max_seconds}s', flush=True)
    identity = None
    try:
        parent = Path(tempfile.gettempdir()).resolve(strict=True)
        scope = Path(tempfile.mkdtemp(prefix='hcv-perf-', dir=parent))
        identity = directory_identity(scope)
        env = dict(os.environ, TEMP=str(scope), TMP=str(scope), TMPDIR=str(scope))
        deadline = int((time.time() + options.max_seconds - (time.monotonic() - started)) * 1000)
        env['HCV_END_MS'] = str(min(deadline, int(env.get('HCV_END_MS', deadline))))
        # A Windows pipe read may still wait for EOF when time expires. Keep
        # partial output on disk so it can be read after closing the job.
        with (scope / 'stdout.log').open('w+b') as stdout, (scope / 'stderr.log').open('w+b') as stderr:
            try:
                timeout = options.max_seconds - (time.monotonic() - started)
                if timeout <= 0:
                    raise subprocess.TimeoutExpired(command, options.max_seconds)
                result = run(command, cwd=PROJECT, env=env, startupinfo=None, stdout=stdout, stderr=stderr,
                             timeout=timeout)
            finally:
                replay_output(stdout, sys.stdout)
                replay_output(stderr, sys.stderr)
        code = result.returncode
        if code == 0 and next(scope.rglob('hermes-e2e-*'), None) is not None:
            print('The test exited without removing its Hermes profile.', file=sys.stderr)
            code = 2
    except subprocess.TimeoutExpired:
        print('Performance budget expired. The run is incomplete.', file=sys.stderr)
        code = 124
    except KeyboardInterrupt:
        print('Performance run interrupted.', file=sys.stderr)
        code = 130
    except OSError as error:
        print(f'Performance runner failed: {error}', file=sys.stderr)
        code = 2
    finally:
        try:
            if identity is not None:
                remove_scope(scope, identity)
        except OSError as error:
            print(f'Could not remove the test files at {scope}: {error}', file=sys.stderr)
            code = 2
        print(f'Performance elapsed: {time.monotonic() - started:.1f}s', flush=True)
    return code


def main(argv):
    if os.name != 'nt':
        print('This Hermes performance runner requires Windows.', file=sys.stderr)
        return 2
    try:
        if argv and argv[0] in ('begin', 'record', 'status'):
            stage.control(STAGES, argv)
            return 0
        options, command = parse_args(argv)
        with stage.writer(STAGES):
            current = stage.read_stage(STAGES)
            stage.require_active(current)
            last = current['runs'][-1] if current['runs'] else {}
            retry = last.get('decision') == 'retry'
            if retry and options.mode == 'timing':
                if options.need_seconds is None:
                    raise ValueError('Estimate the full recheck first with --need-seconds.')
                if options.same_cores and not last.get('cpuMask'):
                    raise ValueError('Cannot change CPU class on a recheck.')
            previous = last.get('cpuMask') if retry else None
            with same_cores(options.same_cores or previous, previous) as mask:
                started = time.monotonic()
                now = time.time()
                if 'HCV_END_MS' in os.environ:
                    options.max_seconds = min(options.max_seconds, int(os.environ['HCV_END_MS']) / 1000 - now)
                options.max_seconds = stage.reserve(current, options.mode, options.max_seconds,
                                                    now, options.samples, options.need_seconds or 1)
                if mask:
                    current['runs'][-1]['cpuMask'] = mask
                # Persist the reservation before starting the process. A killed
                # launcher leaves an incomplete run, never a free second attempt.
                stage.save(STAGES, current)
                code = run_command(options, command, started)
            current['runs'][-1].update(exit=code, seconds=round(time.monotonic() - started, 2))
            stage.save(STAGES, current)
            left = int(stage.remaining(current, time.time()))
            print(f'Stage: {left}s left. Record the result before continuing.', flush=True)
            return code
    except (OSError, ValueError) as error:
        print(f'Performance stage: {error}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
