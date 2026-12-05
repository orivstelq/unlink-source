"""Foreground capacity gate; uses only fixed synthetic fixtures and verified bounds."""
import fcntl
import json
import os
from pathlib import Path
import shutil
import sys
import uuid
from importlib.util import spec_from_file_location, module_from_spec

spec = spec_from_file_location('verification', Path(__file__).with_name('verify-video-worker.py'))
verification = module_from_spec(spec)
spec.loader.exec_module(verification)


def benchmark():
    root = verification.PROJECT / '.tmp' / ('video-worker-' + str(uuid.uuid4()))
    root.mkdir(mode=0o700)
    verification.private_json(root / 'manifest.json', {'purpose': 'synthetic-video-verification', 'run': root.name.removeprefix('video-worker-')})
    controller = verification.Controller(root)
    results = {'profile': 'unchanged-0.5cpu-256MiB-32tasks-16MiBscratch-2x16MiBoutput', 'cases': {}}
    try:
        (root / 'input').mkdir(mode=0o700)
        for case in ['target', 'medium', 'short-hd', 'small', 'small-silent', 'portrait', 'high-fps', 'brief']:
            generated, output = controller.execute('capacity-generate-' + case)
            assert generated['accepted'], 'Synthetic fixture could not be generated'
            source = root / 'input/source.mp4'
            shutil.copyfile(output / 'video.mp4', source)
            os.chmod(source, 0o400)
            shutil.rmtree(output)
            measured, output = controller.execute('capacity-measure-' + case, source=True)
            measured['inputBytes'] = source.stat().st_size
            results['cases'][case] = measured
            verification.private_json(verification.PROJECT / '.tmp/video-capacity.json', results)
            print(json.dumps({'case': case, **measured}), flush=True)
            source.unlink()
            shutil.rmtree(output)
        results['inspectEvidence'] = controller.inspections
    finally:
        controller.cleanup()
        shutil.rmtree(root)
        verification.private_json(verification.PROJECT / '.tmp/video-capacity.json', results)


if __name__ == '__main__':
    os.umask(0o077)
    if sys.flags.optimize or sys.argv[1:] != ['--confirm-disposable-probes']:
        sys.exit('Explicit confirmation and non-optimized Python required')
    with (verification.PROJECT / '.tmp/video-worker-verification.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        benchmark()
