"""Bounded synthetic probes, never a user-upload handler."""
import errno
import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import resource
import signal
import socket
import struct
import subprocess
import sys
import time
import traceback

CGROUP = Path('/sys/fs/cgroup')


def restrict_storage_syscalls():
    # Stack onto Docker's default policy; children/exec cannot remove this filter.
    library = ctypes.CDLL('libseccomp.so.2', use_errno=True)
    library.seccomp_init.argtypes = [ctypes.c_uint32]
    library.seccomp_init.restype = ctypes.c_void_p
    library.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    library.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    library.seccomp_load.argtypes = [ctypes.c_void_p]
    library.seccomp_release.argtypes = [ctypes.c_void_p]
    context = library.seccomp_init(0x7fff0000)
    assert context
    try:
        names = ['fallocate', 'ioctl', 'copy_file_range', 'sendfile', 'splice', 'tee', 'vmsplice',
                 'io_setup', 'io_submit', 'io_destroy', 'io_getevents', 'io_cancel', 'io_pgetevents',
                 'io_uring_setup', 'io_uring_enter', 'io_uring_register', 'ptrace', 'process_vm_readv',
                 'process_vm_writev', 'pidfd_getfd', 'unshare', 'setns', 'mount', 'umount2',
                 'setxattr', 'lsetxattr', 'fsetxattr']
        for name in names:
            number = library.seccomp_syscall_resolve_name(name.encode())
            assert number >= 0
            assert library.seccomp_rule_add(context, 0x00050000 | errno.EPERM, number, 0) == 0
        assert library.seccomp_load(context) == 0
    finally:
        library.seccomp_release(context)


def read(name):
    return (CGROUP / name).read_text().strip()


def counters(name):
    return {k: int(v) for k, v in (line.split() for line in read(name).splitlines())}


def command(args):
    result = subprocess.run(args, capture_output=True, timeout=12, check=True)
    assert len(result.stdout) < 262144 and len(result.stderr) < 262144
    return result.stdout.decode()


def preflight():
    status = dict(line.split(':', 1) for line in Path('/proc/self/status').read_text().splitlines() if ':' in line)
    assert os.getuid() > 0 and os.getgid() > 0
    assert int(status['CapEff'].strip(), 16) == int(status['CapBnd'].strip(), 16) == 0
    assert status['NoNewPrivs'].strip() == '1' and status['Seccomp'].strip() == '2'
    assert int(status['Seccomp_filters']) >= 2
    assert read('cpu.max') == '50000 100000'
    assert read('memory.max') == '268435456' and read('memory.swap.max') == '0'
    assert read('pids.max') == '32'
    assert resource.getrlimit(resource.RLIMIT_FSIZE) == (16777216, 16777216)
    assert resource.getrlimit(resource.RLIMIT_CPU) == (10, 10)
    assert resource.getrlimit(resource.RLIMIT_CORE) == (0, 0)
    assert resource.getrlimit(resource.RLIMIT_NOFILE) == (128, 128)
    temporary_bytes = {path: os.statvfs(path).f_blocks * os.statvfs(path).f_frsize
                       for path in ['/tmp', '/dev/shm', '/dev']}
    assert temporary_bytes['/tmp'] == 16777216 and temporary_bytes['/dev/shm'] == 8388608
    assert 0 < temporary_bytes['/dev'] <= 67108864
    interfaces = sorted(name for _, name in socket.if_nameindex())
    for name in interfaces:
        if name != 'lo':
            assert int((Path('/sys/class/net') / name / 'flags').read_text(), 16) & 1 == 0
    assert len(Path('/proc/net/route').read_text().splitlines()) == 1
    assert all(line.split()[-1] == 'lo' for line in Path('/proc/net/ipv6_route').read_text().splitlines())
    allowed = {'PATH', 'HOSTNAME', 'HOME', 'LANG', 'PYTHONDONTWRITEBYTECODE', 'PYTHONUNBUFFERED'}
    assert set(os.environ) <= allowed
    for path in ['/var/run/docker.sock', '/run/docker.sock', '/host-only/sentinel', '/input/sibling-secret', '/Users', '/app/.env']:
        assert not Path(path).exists()
    for path in ['/etc/unlinked-write-probe', '/input/unlinked-write-probe', '/etc/hosts', '/etc/hostname', '/etc/resolv.conf']:
        try:
            # Existing system files must also be inaccessible to this non-root UID.
            with Path(path).open('ab') as output:
                output.write(b'synthetic')
            raise AssertionError('Read-only path was writable')
        except OSError as error:
            assert error.errno in [errno.EROFS, errno.EACCES, errno.EPERM]
    try:
        os.setuid(0)
        raise AssertionError('Unexpected root access')
    except PermissionError:
        pass
    return {'uid': os.getuid(), 'gid': os.getgid(), 'capabilities': 0, 'noNewPrivileges': True,
            'seccomp': 2, 'seccompFilters': int(status['Seccomp_filters']), 'cpuMax': read('cpu.max'), 'memoryMax': int(read('memory.max')),
            'swapMax': int(read('memory.swap.max')), 'pidsMax': int(read('pids.max')),
            'interfaces': interfaces, 'externalRoutes': 0, 'environmentNames': sorted(os.environ),
            'temporaryFilesystemBytes': temporary_bytes, 'cpuSecondsPerProcess': 10,
            'fileDescriptorLimit': 128, 'coreDumpBytes': 0}


def main(mode):
    evidence = preflight()  # Refuse exhaustion probes if effective limits are missing.
    if mode.startswith('capacity-'):
        from capacity import run
        return run(mode)
    if mode == 'transcode':
        from transcode import run
        return run()
    if mode == 'preflight':
        return evidence
    if mode == 'versions':
        binaries = {}
        for name in ['ffmpeg', 'ffprobe']:
            path = Path('/usr/bin') / name
            header = path.read_bytes()[:20]
            assert header[:4] == b'\x7fELF' and header[4] == 2 and struct.unpack('<H', header[18:20])[0] == 183
            binaries[name] = {'version': command([str(path), '-version']).splitlines()[0],
                              'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'elfMachine': 183}
        encoders = command(['ffmpeg', '-hide_banner', '-encoders'])
        decoders = command(['ffmpeg', '-hide_banner', '-decoders'])
        assert 'libx264' in encoders and ' aac ' in encoders and ' h264 ' in decoders and ' aac ' in decoders
        return {'binaries': binaries, 'machine': platform.machine(), 'encoders': ['libx264', 'aac'],
                'decoders': ['h264', 'aac'], 'packages': Path('/opt/unlinked/packages.txt').read_text().splitlines()}
    if mode == 'network':
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            try:
                fcntl.ioctl(sock, 0x8914, struct.pack('16sH14s', b'lo', 1, b''))
                raise AssertionError('Network administration was permitted')
            except OSError as error:
                assert error.errno in [errno.EPERM, errno.EACCES]
        errors = []
        for host, port, kind in [('1.1.1.1', 443, socket.SOCK_STREAM), ('192.168.65.2', 5432, socket.SOCK_STREAM), ('1.1.1.1', 53, socket.SOCK_DGRAM)]:
            with socket.socket(socket.AF_INET, kind) as sock:
                # No external routes: connect fails immediately. settimeout uses
                # FIONBIO ioctl, intentionally blocked by the storage policy.
                try:
                    sock.connect((host, port))
                    raise AssertionError('Unexpected external route')
                except OSError as error:
                    assert error.errno in [errno.ENETUNREACH, errno.EHOSTUNREACH, errno.EPERM, errno.EACCES]
                    errors.append(errno.errorcode[error.errno])
        return {'networkDenied': errors}
    if mode == 'cpu':
        before = counters('cpu.stat'); started = time.monotonic()
        while time.monotonic() - started < 2.5:
            hashlib.sha256(b'synthetic' * 4096).digest()
        elapsed = time.monotonic() - started; after = counters('cpu.stat')
        usage = after['usage_usec'] - before['usage_usec']
        assert after['nr_throttled'] > before['nr_throttled']
        assert usage < elapsed * 750000 + 100000
        return {'wallSeconds': round(elapsed, 3), 'cpuUseMicroseconds': usage,
                'throttledPeriods': after['nr_throttled'] - before['nr_throttled']}
    if mode == 'memory':
        before = counters('memory.events'); child = os.fork()
        if child == 0:
            chunks = []
            for _ in range(128):
                block = bytearray(4 * 1024 * 1024)
                for offset in range(0, len(block), 4096):
                    block[offset] = 1
                chunks.append(block)
            os._exit(2)
        _, status = os.waitpid(child, 0)
        after = counters('memory.events')
        assert os.WIFSIGNALED(status) and os.WTERMSIG(status) == signal.SIGKILL
        assert after['oom_kill'] > before['oom_kill']
        return {'childSignal': 9, 'oomKills': after['oom_kill'] - before['oom_kill'], 'memoryPeakBytes': int(read('memory.peak'))}
    if mode == 'pids':
        children = []; rejected = False
        try:
            for _ in range(40):
                try:
                    child = os.fork()
                except OSError as error:
                    assert error.errno == errno.EAGAIN
                    rejected = True
                    break
                if child == 0:
                    time.sleep(20)
                    os._exit(0)
                children.append(child)
            assert rejected
            return {'spawnedChildren': len(children), 'pidsCurrent': int(read('pids.current')), 'forkRejected': True}
        finally:
            for child in children:
                os.kill(child, signal.SIGKILL)
                os.waitpid(child, 0)
    if mode == 'output-quota':
        signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
        sizes = []
        for name in ['video.mp4', 'poster.png']:
            with (Path('/output') / name).open('wb', buffering=0) as output:
                try:
                    for _ in range(17):
                        output.write(b'x' * 1024 * 1024)
                    raise AssertionError('Persistent output cap bypassed')
                except OSError as error:
                    assert error.errno == errno.EFBIG
                try:
                    os.ftruncate(output.fileno(), 16777217)
                    raise AssertionError('Truncate bypassed the file cap')
                except OSError as error:
                    assert error.errno == errno.EFBIG
            sizes.append((Path('/output') / name).stat().st_size)
        try:
            Path('/output/extra').write_text('synthetic')
            raise AssertionError('Unexpected third persistent file')
        except OSError as error:
            assert error.errno in [errno.EROFS, errno.EACCES]
        try:
            resource.setrlimit(resource.RLIMIT_FSIZE, (33554432, 33554432))
            raise AssertionError('Hard file limit could be raised')
        except (ValueError, PermissionError):
            pass
        assert sizes == [16777216, 16777216]
        libc = ctypes.CDLL(None, use_errno=True)
        libc.fallocate.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_longlong, ctypes.c_longlong]
        with Path('/output/video.mp4').open('r+b', buffering=0) as output:
            allocated = libc.fallocate(output.fileno(), 1, 0, 33554432)
            allocation_error = ctypes.get_errno()
            assert allocated == -1 and allocation_error == errno.EPERM
            with Path('/input/source.mp4').open('rb') as source:
                try:
                    fcntl.ioctl(output.fileno(), 0x40049409, source.fileno())
                    raise AssertionError('Clone bypassed the persistent quota')
                except OSError as error:
                    assert error.errno == errno.EPERM
                    clone_error = error.errno
                try:
                    os.copy_file_range(source.fileno(), output.fileno(), 33554432)
                    raise AssertionError('Alternate copy path was permitted')
                except OSError as error:
                    assert error.errno == errno.EPERM
            try:
                os.setxattr(output.fileno(), 'user.unlinked-synthetic', b'synthetic')
                raise AssertionError('Extended-attribute allocation was permitted')
            except OSError as error:
                assert error.errno == errno.EPERM
        inherited = json.loads(command(['python3', '-c',
            'import json,resource; from pathlib import Path; '
            's=dict(line.split(":",1) for line in Path("/proc/self/status").read_text().splitlines() if ":" in line); '
            'print(json.dumps({"fsize":resource.getrlimit(resource.RLIMIT_FSIZE),"filters":int(s["Seccomp_filters"])}))']))
        assert inherited['fsize'] == [16777216, 16777216] and inherited['filters'] >= 2
        return {'perFileBytes': sizes, 'totalPersistentBytes': sum(sizes), 'writeAndTruncateDenied': 'EFBIG', 'thirdFileDenied': True,
                'hardLimitRaiseDenied': True, 'keepSizeAllocationDenied': errno.errorcode[allocation_error],
                'oversizeCloneDenied': errno.errorcode[clone_error], 'alternateCopyAndXattrDenied': 'EPERM', 'execInheritance': inherited}
    if mode == 'scratch':
        directory = Path('/tmp')
        capacity = os.statvfs(directory).f_blocks * os.statvfs(directory).f_frsize
        assert 0 < capacity <= 16 * 1024 * 1024
        written = 0; error_code = None
        try:
            for index in range(80):
                with (directory / ('fill-%d' % index)).open('xb', buffering=0) as output:
                    for _ in range(8):
                        written += output.write(b'x' * 1024 * 1024)
                    os.fsync(output.fileno())
        except OSError as error:
            assert error.errno == errno.ENOSPC
            error_code = errno.errorcode[error.errno]
        assert error_code == 'ENOSPC'
        assert written <= 16 * 1024 * 1024
        return {'writtenBytes': written, 'error': error_code,
                'filesystemBytes': os.statvfs(directory).f_blocks * os.statvfs(directory).f_frsize}
    if mode == 'generate':
        command(['ffmpeg', '-v', 'error', '-nostdin', '-threads', '1', '-filter_threads', '1',
                 '-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
                 '-t', '1', '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
                 '-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-r', '30',
                 '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', '-y', '/output/video.mp4'])
        value = json.loads(command(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', '/output/video.mp4']))
        assert [s['codec_name'] for s in value['streams']] == ['h264', 'aac']
        command(['ffmpeg', '-v', 'error', '-nostdin', '-threads', '1', '-filter_threads', '1',
                 '-i', '/output/video.mp4', '-map', '0:v:0', '-frames:v', '1', '-c:v', 'png', '-threads', '1',
                 '-update', '1', '-y', '/output/poster.png'])
        assert Path('/output/poster.png').read_bytes()[:8] == b'\x89PNG\r\n\x1a\n'
        return {'codecs': ['h264', 'aac'], 'width': value['streams'][0]['width'], 'height': value['streams'][0]['height'],
                'frameRate': value['streams'][0]['avg_frame_rate'], 'duration': value['format']['duration'],
                'bytes': Path('/output/video.mp4').stat().st_size, 'posterBytes': Path('/output/poster.png').stat().st_size}
    if mode == 'input':
        source = Path('/input/source.mp4')
        assert source.is_file()
        try:
            source.open('wb').close()
            raise AssertionError('Input was writable')
        except OSError as error:
            assert error.errno in [errno.EROFS, errno.EACCES, errno.EPERM]
        command(['ffmpeg', '-v', 'error', '-nostdin', '-threads', '1', '-filter_threads', '1',
                 '-protocol_whitelist', 'file', '-format_whitelist', 'mov', '-i', str(source),
                 '-map', '0:v:0', '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
                 '-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
                 '-c:a', 'aac', '-movflags', '+faststart', '-y', '/output/video.mp4'])
        value = json.loads(command(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', '/output/video.mp4']))
        assert [s['codec_name'] for s in value['streams']] == ['h264', 'aac']
        return {'inputReadOnly': True, 'transcodeBytes': Path('/output/video.mp4').stat().st_size, 'codecs': ['h264', 'aac']}
    if mode == 'stall':
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        Path('/output/video.mp4').write_text('synthetic interrupted output')
        while True:
            time.sleep(1)
    if mode == 'flood':
        for _ in range(64):
            os.write(1, b'x' * 65536)
        return {'unexpected': 'unbounded output accepted'}
    raise AssertionError('Unknown probe')


if __name__ == '__main__':
    os.umask(0o077)
    try:
        restrict_storage_syscalls()
        print(json.dumps(main(sys.argv[1]), sort_keys=True))
    except Exception as error:
        # Codec stderr can contain sensitive filenames/content in a future workload.
        print(json.dumps({'status': 'failed', 'category': type(error).__name__,
                          'probeLine': traceback.extract_tb(error.__traceback__)[-1].lineno}), file=sys.stderr)
        sys.exit(1)
