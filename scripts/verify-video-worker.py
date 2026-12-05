"""Trusted bounded Docker launcher, recovery and synthetic security verification."""
import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
import selectors
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import traceback
import uuid

PROJECT = Path(__file__).resolve().parent.parent
LABEL = 'com.unlinked.video.verification'
LOCK = PROJECT / 'ops/video-worker/image.lock.json'
SOURCES = ['Dockerfile', '.dockerignore', 'probe.py', 'capacity.py', 'transcode.py']
CAPACITY_MODES = ['capacity-' + action + '-' + case for action in ['generate', 'measure']
                  for case in ['target', 'medium', 'short-hd', 'small', 'small-silent', 'portrait', 'high-fps', 'brief', 'dimensions', 'streams', 'codec']]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def private_json(path, value):
    temporary = path.with_name(path.name + '.' + str(uuid.uuid4()) + '.tmp')
    with temporary.open('x') as output:
        os.chmod(temporary, 0o600)
        json.dump(value, output, indent=2)
        output.write('\n')
        output.flush()
        os.fsync(output.fileno())
    os.replace(temporary, path)


class Docker:
    def __init__(self):
        self.cli = Path.home() / '.docker/bin/docker'
        assert self.cli.is_file(), 'Docker Desktop user CLI required'
        self.env = {k: v for k, v in os.environ.items() if k not in ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG']}
        self.env['PATH'] = '/Applications/Docker.app/Contents/Resources/bin:' + self.env.get('PATH', '')
        context = json.loads(self.call(['context', 'inspect', 'desktop-linux'], local=False))[0]
        endpoint = context['Endpoints']['docker']['Host']
        assert endpoint == 'unix://' + str(Path.home() / '.docker/run/docker.sock'), 'Expected Desktop local user socket'

    def call(self, args, local=True, timeout=30, check=True):
        result = subprocess.run([str(self.cli), *(['--context', 'desktop-linux'] if local else []), *args],
                                env=self.env, capture_output=True, timeout=timeout)
        if check and result.returncode:
            category = 'unknown'
            for marker in ['permission denied', 'Mounts denied', 'No such container', 'error while creating mount source path', 'executable file not found', 'file exists']:
                if marker.encode() in result.stderr:
                    category = marker
                    break
            raise RuntimeError('Docker operation failed: ' + args[0] + '; ' + category)
        return result.stdout.decode()

    def inspect(self, name):
        return json.loads(self.call(['inspect', name]))[0]


def build_reviewed_image():
    docker = Docker()
    context = PROJECT / 'ops/video-worker'
    sources = {name: digest(context / name) for name in SOURCES}
    output = PROJECT / '.tmp/video-worker-build-id'
    with (PROJECT / '.tmp/video-worker-reviewed-build.log').open('wb') as log:
        result = subprocess.run([str(docker.cli), '--context', 'desktop-linux', 'build', '--platform=linux/arm64',
                                 '--provenance=false', '--iidfile', str(output), str(context)],
                                env=docker.env, stdout=log, stderr=subprocess.STDOUT, timeout=360)
    assert result.returncode == 0, 'Reviewed image build failed'
    assert sources == {name: digest(context / name) for name in sources}, 'Worker sources changed during the build'
    identity = output.read_text().strip()
    image = json.loads(docker.call(['image', 'inspect', identity]))[0]
    assert image['Os'] == 'linux' and image['Architecture'] == 'arm64' and image['Config']['User'] == '65532:65532'
    private_json(LOCK, {'imageId': identity, 'registryDigest': None, 'platform': 'linux/arm64',
                       'base': 'docker.io/library/debian@sha256:24a01011d10eba3a023bc8585b9650b8b29021240d4217c05b905e09ef4a5232',
                       'baseIndexDigest': 'sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2',
                       'baseSourceRevision': '3b26c3995c7fae47d95ba678632a3520e97054f7',
                       'debianSnapshot': '20261113T000000Z', 'ffmpegPackage': '7:7.1.5-0+deb13u1',
                       'pythonMetaPackage': 'python3=3.13.5-1', 'libseccompPackage': 'libseccomp2=2.6.0-2', 'sourceSha256': sources})
    print(json.dumps({'build': 'completed', 'imageId': identity}))


def validate_root(root):
    assert root.parent == (PROJECT / '.tmp').resolve() and root.name.startswith('video-worker-')
    uuid.UUID(root.name[len('video-worker-'):])
    assert root.is_dir() and root.resolve() == root and root.stat().st_mode & 0o077 == 0
    assert root.stat().st_uid == os.getuid()
    value = json.loads((root / 'manifest.json').read_text())
    assert value['run'] == root.name[len('video-worker-'):] and value['purpose'] in ['synthetic-video-verification', 'local-video-processing']
    return value


class Controller:
    def __init__(self, root, recovery_only=False):
        self.root = root
        self.manifest = validate_root(root)
        self.run = self.manifest['run']
        self.docker = Docker()
        self.inspections = {}
        assert os.getuid() > 0 and os.getgid() > 0, 'Non-root controller identity required'
        if recovery_only:
            return
        self.image = json.loads(LOCK.read_text())
        for name in SOURCES:
            assert digest(PROJECT / 'ops/video-worker' / name) == self.image['sourceSha256'][name], 'Rebuild/review changed worker sources'
        image = json.loads(self.docker.call(['image', 'inspect', self.image['imageId']]))[0]
        assert image['Id'] == self.image['imageId'] and image['Architecture'] == 'arm64' and image['Os'] == 'linux'
        assert image['Config']['User'] == '65532:65532'

    def create(self, mode, source=False):
        assert mode in ['preflight', 'versions', 'network', 'cpu', 'memory', 'pids', 'scratch', 'output-quota', 'generate', 'input', 'stall', 'flood', 'transcode'] + CAPACITY_MODES
        name = 'unlinked-video-' + self.run + '-' + mode
        output = self.root / 'outputs' / mode
        output.mkdir(parents=True, mode=0o700)
        for slot in ['video.mp4','poster.png']:
            (output / slot).touch(mode=0o600, exist_ok=False)
        persistent = mode in ['output-quota', 'generate', 'input', 'stall', 'transcode'] + CAPACITY_MODES
        args = ['create', '--pull=never', '--platform=linux/arm64', '--name', name, '--label', LABEL + '=' + self.run,
                '--user', str(os.getuid()) + ':' + str(os.getgid()), '--init', '--read-only', '--network=none', '--cap-drop=ALL',
                '--security-opt=no-new-privileges', '--cgroupns=private', '--cpus=0.5', '--memory=256m', '--memory-swap=256m',
                '--pids-limit=32', '--shm-size=8m', '--restart=no', '--stop-timeout=1', '--log-driver=none',
                '--ulimit', 'nofile=128:128', '--ulimit', 'core=0:0', '--ulimit', 'cpu=10:10', '--ulimit', 'fsize=16777216:16777216',
                '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,size=16777216,mode=1777']
        if persistent:
            for slot in ['video.mp4','poster.png']:
                args += ['--mount', 'type=bind,src=' + str(output / slot) + ',dst=/output/' + slot]
        if source:
            args += ['--mount', 'type=bind,src=' + str(self.root / 'input/source.mp4') + ',dst=/input/source.mp4,readonly']
        args += [self.image['imageId'], mode]
        self.docker.call(args)
        details = self.docker.inspect(name)
        config = details['HostConfig']
        assert details['Config']['User'] == str(os.getuid()) + ':' + str(os.getgid()) and config['ReadonlyRootfs']
        assert config['NetworkMode'] == 'none' and config['CapDrop'] == ['ALL'] and not config['Privileged']
        assert config['SecurityOpt'] == ['no-new-privileges'] and config['CgroupnsMode'] == 'private'
        assert config['NanoCpus'] == 500000000 and config['Memory'] == config['MemorySwap'] == 268435456
        assert config['PidsLimit'] == 32 and config['ShmSize'] == 8388608
        assert config['PidMode'] != 'host' and config['IpcMode'] != 'host' and config['UTSMode'] != 'host'
        assert not config['Binds'] and not config['VolumesFrom'] and not config['Devices']
        assert not config['DeviceRequests'] and not config['PortBindings']
        assert len(details['Mounts']) == 2 * int(persistent) + int(source)
        for mount in details['Mounts']:
            assert mount['Destination'] in ['/output/video.mp4','/output/poster.png','/input/source.mp4']
            is_output = mount['Destination'].startswith('/output/')
            expected = output / Path(mount['Destination']).name if is_output else self.root / 'input/source.mp4'
            assert expected.is_file() and not expected.is_symlink()
            assert mount['Type'] == 'bind' and mount['Source'] == str(expected)
            assert mount['RW'] == is_output
        assert set(item.split('=', 1)[0] for item in details['Config']['Env']) <= {'PATH', 'HOME', 'LANG', 'PYTHONDONTWRITEBYTECODE', 'PYTHONUNBUFFERED'}
        self.inspections[mode] = {
            'image': details['Image'], 'user': details['Config']['User'],
            'hostConfig': {key: config[key] for key in ['ReadonlyRootfs', 'NetworkMode', 'CapDrop', 'Privileged',
                'SecurityOpt', 'CgroupnsMode', 'NanoCpus', 'Memory', 'MemorySwap', 'PidsLimit', 'ShmSize',
                'Tmpfs', 'Ulimits', 'RestartPolicy', 'LogConfig', 'Init', 'PortBindings', 'PidMode', 'IpcMode',
                'UTSMode', 'Binds', 'VolumesFrom', 'Devices', 'DeviceRequests']},
            'mounts': [{'destination': m['Destination'], 'type': m['Type'], 'writable': m['RW'],
                        'sourceKind': 'single-owner-regular-file'} for m in details['Mounts']],
            'environmentNames': sorted(item.split('=', 1)[0] for item in details['Config']['Env'])}
        private_json(self.root / (mode + '-inspect.json'), details)
        return name, output

    def remove(self, name):
        details = self.docker.inspect(name)
        assert details['Config']['Labels'].get(LABEL) == self.run
        self.docker.call(['rm', '--force', name])

    def execute(self, mode, source=False, timeout=18):
        name, output = self.create(mode, source)
        started = time.monotonic()
        process = subprocess.Popen([str(self.docker.cli), '--context', 'desktop-linux', 'start', '--attach', name],
                                   env=self.docker.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        reason = None
        try:
            buffers = {process.stdout: bytearray(), process.stderr: bytearray()}
            with selectors.DefaultSelector() as selector:
                for stream in buffers:
                    selector.register(stream, selectors.EVENT_READ)
                while selector.get_map():
                    if time.monotonic() - started >= timeout:
                        reason = 'timeout'
                        break
                    for key, _ in selector.select(0.05):
                        chunk = os.read(key.fileobj.fileno(), 16384)
                        if not chunk:
                            selector.unregister(key.fileobj)
                        elif sum(len(b) for b in buffers.values()) + len(chunk) > 262144:
                            reason = 'output'
                            break
                        else:
                            buffers[key.fileobj].extend(chunk)
                    if reason:
                        break
            if reason:
                self.docker.call(['stop', '--time=1', name], timeout=8)
                process.kill()
            process.wait(timeout=5)
            stdout, stderr = bytes(buffers[process.stdout]), bytes(buffers[process.stderr])
            details = self.docker.inspect(name)
            assert not details['State']['Running']
            elapsed = round(time.monotonic() - started, 3)
            if mode == 'stall':
                assert reason == 'timeout' and details['State']['ExitCode'] == 137 and (output / 'video.mp4').stat().st_size > 0
                value = {'deadlineSeconds': timeout, 'forcedExitCode': 137, 'wallSeconds': elapsed}
            elif mode == 'flood':
                assert reason == 'output' and len(stdout) + len(stderr) <= 262144
                value = {'capturedBytes': len(stdout) + len(stderr), 'outputCapBytes': 262144, 'terminated': True}
            else:
                if reason or process.returncode or details['State']['ExitCode']:
                    try:
                        diagnostic = json.loads(stderr)
                        diagnostic = {key: diagnostic[key] for key in ['category', 'probeLine'] if key in diagnostic}
                    except (ValueError, TypeError):
                        diagnostic = {'category': 'Unavailable'}
                    private_json(self.root / (mode + '-failure.json'), {'exitCode': details['State']['ExitCode'],
                                 'diagnostic': diagnostic, 'terminationReason': reason})
                assert not reason and process.returncode == details['State']['ExitCode'] == 0, 'Probe failed: ' + mode
                assert len(stdout) < 262144 and len(stderr) < 262144
                value = json.loads(stdout)
            value['controllerWallSeconds'] = elapsed
            if mode == 'output-quota':
                allocated = sum((output / slot).stat().st_blocks * 512 for slot in ['video.mp4', 'poster.png'])
                assert allocated <= 33554432, 'Physical output allocation exceeded the two-file cap'
                value['hostAllocatedBytes'] = allocated
            return value, output
        finally:
            if process.poll() is None:
                self.docker.call(['kill', name], check=False)
                process.kill()
                process.wait(timeout=5)
            process.stdout.close()
            process.stderr.close()
            self.remove(name)

    def recover_containers(self):
        names = self.docker.call(['ps', '--all', '--filter', 'label=' + LABEL + '=' + self.run, '--format', '{{.Names}}']).splitlines()
        for name in names:
            self.remove(name)
        return len(names)

    def cleanup(self):
        removed = self.recover_containers()
        return removed


def interrupted_child(root):
    controller = Controller(root)
    name, output = controller.create('stall')
    controller.docker.call(['start', name])
    end = time.monotonic() + 8
    while (output / 'video.mp4').stat().st_size == 0:
        assert time.monotonic() < end
        time.sleep(0.05)
    private_json(root / 'interrupted.json', {'name': name, 'run': controller.run})
    os.kill(os.getpid(), signal.SIGKILL)


def verify():
    run = str(uuid.uuid4())
    root = PROJECT / '.tmp' / ('video-worker-' + run)
    root.mkdir(mode=0o700)
    private_json(root / 'manifest.json', {'purpose': 'synthetic-video-verification', 'run': run})
    result = {'status': 'blocked', 'syntheticOnly': True, 'checks': {},
              'verifiedAtUtc': datetime.now(timezone.utc).isoformat()}
    controller = None
    try:
        controller = Controller(root)
        result['imageId'] = controller.image['imageId']
        info = json.loads(controller.docker.call(['info', '--format', '{{json .}}']))
        result['engine'] = {key: info[key] for key in ['ServerVersion', 'OSType', 'Architecture', 'CgroupVersion',
                           'CgroupDriver', 'NCPU', 'MemTotal', 'Driver', 'SecurityOptions']}
        assert info['OSType'] == 'linux' and info['Architecture'] == 'aarch64' and info['CgroupVersion'] == '2'
        assert not any(p != root and p.is_dir() and (p / 'manifest.json').is_file() for p in root.parent.glob('video-worker-*')), 'Recover abandoned verification first'
        result['persistentOutputPolicy'] = {'slots': 2, 'perFileBytes': 16777216, 'perJobBytes': 33554432, 'writableDirectoryMounts': 0}
        (root / 'input').mkdir(mode=0o700)
        with (root / 'input/source.mp4').open('xb') as source:
            source.truncate(20 * 1024 * 1024)  # Sparse synthetic clone-boundary fixture, never decoded.
        os.chmod(root / 'input/source.mp4', 0o400)
        for mode in ['preflight', 'versions', 'network', 'cpu', 'memory', 'pids', 'scratch', 'output-quota', 'generate']:
            value, output = controller.execute(mode, source=(mode == 'output-quota'))
            if mode == 'generate':
                (root / 'input/source.mp4').unlink()
                shutil.copyfile(output / 'video.mp4', root / 'input/source.mp4')
                os.chmod(root / 'input/source.mp4', 0o400)
            result['checks'][mode] = value
            shutil.rmtree(output)
            print(json.dumps({'probe': mode, 'status': 'passed'}), flush=True)
        result['checks']['input'], output = controller.execute('input', source=True)
        shutil.rmtree(output)
        result['checks']['timeout'], output = controller.execute('stall', timeout=2)
        shutil.rmtree(output)
        result['checks']['output-flood'], output = controller.execute('flood')
        shutil.rmtree(output)
        child = subprocess.run([sys.executable, str(Path(__file__).resolve()), '--interrupted-child', str(root)], capture_output=True, timeout=15)
        assert child.returncode == -signal.SIGKILL
        journal = json.loads((root / 'interrupted.json').read_text())
        assert journal['run'] == run and controller.docker.inspect(journal['name'])['State']['Running']
        assert controller.recover_containers() == 1
        result['checks']['interruption'] = {'controllerSignal': 9, 'abandonedContainersRecovered': 1, 'partialOutputDiscarded': True}
        result['status'] = 'passed'
    except Exception as error:
        result['failureCategory'] = type(error).__name__
        result['failureLine'] = traceback.extract_tb(error.__traceback__)[-1].lineno
        result['probeFailures'] = {path.stem: json.loads(path.read_text()) for path in root.glob('*-failure.json')}
        if isinstance(error, RuntimeError):
            result['failureOperation'] = str(error)
        private_json(PROJECT / '.tmp/video-worker-result.json', result)
        raise
    finally:
        if controller is not None:
            controller.cleanup()
            result['inspectEvidence'] = controller.inspections
        shutil.rmtree(root)
        result['cleanup'] = {'containersRemaining': 0, 'writableDirectoryMounts': 0, 'privateRunFilesRemoved': True}
        private_json(PROJECT / '.tmp/video-worker-result.json', result)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument('--build-reviewed-image', action='store_true')
    modes.add_argument('--confirm-disposable-probes', action='store_true')
    modes.add_argument('--recover', type=Path)
    modes.add_argument('--process-root', type=Path)
    modes.add_argument('--interrupted-child', type=Path, help=argparse.SUPPRESS)
    arguments = parser.parse_args()
    os.umask(0o077)
    try:
        if sys.flags.optimize:
            raise RuntimeError('Python optimization disables verification assertions')
        (PROJECT / '.tmp').mkdir(mode=0o700, exist_ok=True)
        if arguments.interrupted_child:
            interrupted_child(arguments.interrupted_child.resolve())
        else:
            assert sys.platform == 'darwin', 'Docker Desktop verification requires macOS'
            with (PROJECT / '.tmp/video-worker-verification.lock').open('a') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                if arguments.build_reviewed_image:
                    assert not arguments.confirm_disposable_probes and not arguments.recover
                    build_reviewed_image()
                elif arguments.process_root:
                    root = arguments.process_root.resolve()
                    controller = Controller(root)
                    assert controller.manifest['purpose'] == 'local-video-processing'
                    try:
                        value, output = controller.execute('transcode', source=True)
                        private_json(root / 'processed.json', value)
                        print(json.dumps({'status': 'processed'}))
                    finally:
                        controller.cleanup()
                elif arguments.recover:
                    root = arguments.recover.resolve()
                    controller = Controller(root, recovery_only=True)
                    controller.cleanup()
                    shutil.rmtree(root)
                    print(json.dumps({'recovery': 'completed'}))
                else:
                    assert arguments.confirm_disposable_probes, 'Explicit disposable-probe confirmation required'
                    result = verify()
                    print(json.dumps({'status': result['status'], 'checks': len(result['checks'])}))
    except Exception as error:
        print(json.dumps({'status': 'blocked', 'category': type(error).__name__}), file=sys.stderr)
        sys.exit(1)
