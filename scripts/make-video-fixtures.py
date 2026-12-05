"""Create only disposable synthetic MP4 fixtures, inside the verified worker."""
import fcntl
import os
from pathlib import Path
import shutil
import sys
import uuid
from importlib.util import spec_from_file_location, module_from_spec

spec = spec_from_file_location('verification', Path(__file__).with_name('verify-video-worker.py'))
v = module_from_spec(spec)
spec.loader.exec_module(v)


def create(destination, cases):
    assert destination.parent == (v.PROJECT / '.tmp').resolve()
    uuid.UUID(destination.name.removeprefix('video-fixtures-'))
    assert destination.name.startswith('video-fixtures-')
    destination.mkdir(mode=0o700)
    run = str(uuid.uuid4())
    root = v.PROJECT / '.tmp' / ('video-worker-' + run)
    root.mkdir(mode=0o700)
    v.private_json(root / 'manifest.json', {'run': run, 'purpose': 'synthetic-video-verification'})
    controller = v.Controller(root)
    try:
        for case in cases:
            value, output = controller.execute('capacity-generate-' + case)
            assert value['accepted']
            shutil.copyfile(output / 'video.mp4', destination / (case + '.mp4'))
            os.chmod(destination / (case + '.mp4'), 0o600)
            shutil.rmtree(output)
    except Exception:
        shutil.rmtree(destination)
        raise
    finally:
        controller.cleanup()
        shutil.rmtree(root)


if __name__ == '__main__':
    os.umask(0o077)
    if sys.flags.optimize or len(sys.argv) not in [3, 4] or sys.argv[1] != '--destination':
        sys.exit('Explicit disposable destination required')
    cases = ['brief'] if len(sys.argv) == 4 and sys.argv[3] == '--brief-only' else ['brief', 'small-silent', 'portrait', 'target', 'high-fps', 'dimensions', 'streams', 'codec']
    with (v.PROJECT / '.tmp/video-worker-verification.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        create(Path(sys.argv[2]).resolve(), cases)
