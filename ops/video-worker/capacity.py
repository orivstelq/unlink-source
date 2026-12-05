"""Fixed synthetic fixtures and measurements under the unchanged worker policy."""
import json
from pathlib import Path
import os
import subprocess
import time
from probe import command, counters, read

CASES = {
    'target': (60, 1280, 720, 30, True),
    'medium': (30, 1280, 720, 30, True),
    'short-hd': (10, 1280, 720, 30, False),
    'small': (10, 640, 360, 30, True),
    'small-silent': (10, 640, 360, 15, False),
    'portrait': (10, 360, 640, 30, True),
    'high-fps': (5, 640, 360, 60, True),
    'brief': (3, 320, 180, 24, True),
    'dimensions': (1, 1920, 1080, 24, False),
    'streams': (1, 160, 96, 24, True),
    'codec': (1, 160, 96, 24, False),
}


def measure(mode):
    action, key = mode.removeprefix('capacity-').split('-', 1)
    duration, width, height, fps, audio = CASES[key]
    started = time.monotonic()
    before = counters('cpu.stat')
    if action == 'generate':
        args = ['ffmpeg', '-v', 'error', '-nostdin', '-threads', '1', '-filter_threads', '1',
                '-f', 'lavfi', '-i', f'testsrc2=size={width}x{height}:rate={fps}']
        if audio:
            args += ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000']
        args += ['-t', '1', '-map', '0:v:0'] + (['-map', '1:a:0'] if audio else [])
        if key == 'streams':
            args += ['-map', '0:v:0']
        args += (['-c:v', 'mpeg4', '-threads', '1'] if key == 'codec' else ['-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast']) + ['-pix_fmt', 'yuv420p',
                 '-b:v', '512k', '-maxrate', '512k', '-bufsize', '512k']
        if audio:
            args += ['-c:a', 'aac', '-b:a', '64k']
        command(args + ['-y', '/tmp/segment.mp4'])
        command(['ffmpeg', '-v', 'error', '-nostdin', '-threads', '1', '-protocol_whitelist', 'file',
                 '-stream_loop', str(duration - 1), '-i', '/tmp/segment.mp4', '-t', str(duration),
                 '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-bsf:v', f'setts=pts=N/({fps}*TB):dts=N/({fps}*TB):duration=1/({fps}*TB)', '-map_metadata', '-1',
                 *( ['-map', '0:v:1'] if key == 'streams' else [] ),
                 '-metadata', 'comment=unlinked-synthetic-private-metadata', '-metadata', 'location=+12.000+034.000/',
                 '-metadata:s:v:0', 'title=unlinked-synthetic-private-metadata',
                 '-movflags', '+faststart', '-y', '/output/video.mp4'])
    else:
        assert action == 'measure'
        command(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov',
                 '-show_streams', '-show_format', '-of', 'json', '/input/source.mp4'])
        command(['ffmpeg', '-v', 'error', '-xerror', '-nostdin', '-threads', '1', '-filter_threads', '1',
                 '-protocol_whitelist', 'file', '-format_whitelist', 'mov', '-i', '/input/source.mp4',
                 '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1',
                 '-vf', ('scale=1280:1280' if key == 'target' else 'scale=640:640') + ':force_original_aspect_ratio=decrease:force_divisible_by=2',
                 '-r', '30', '-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast', '-crf', '28',
                 '-maxrate', '1500k', '-bufsize', '1500k', '-pix_fmt', 'yuv420p',
                 '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '-y', '/output/video.mp4'])
        command(['ffmpeg', '-v', 'error', '-xerror', '-nostdin', '-threads', '1', '-filter_threads', '1',
                 '-i', '/output/video.mp4', '-map', '0:v:0', '-frames:v', '1', '-threads', '1',
                 '-c:v', 'png', '-update', '1', '-y', '/output/poster.png'])
        command(['ffmpeg', '-v', 'error', '-xerror', '-nostdin', '-threads', '1',
                 '-i', '/output/video.mp4', '-map', '0:v:0', '-map', '0:a:0?', '-f', 'null', '-'])
    after = counters('cpu.stat')
    scratch = os.statvfs('/tmp')
    return {'case': key, 'durationSeconds': duration, 'width': width, 'height': height, 'fps': fps, 'audio': audio,
            'wallSeconds': round(time.monotonic() - started, 3), 'cpuMicroseconds': after['usage_usec'] - before['usage_usec'],
            'memoryPeakBytes': int(read('memory.peak')), 'scratchUsedBytes': (scratch.f_blocks - scratch.f_bfree) * scratch.f_frsize,
            'outputBytes': Path('/output/video.mp4').stat().st_size, 'posterBytes': Path('/output/poster.png').stat().st_size}


def run(mode):
    started = time.monotonic()
    before = counters('cpu.stat')
    try:
        return {'accepted': True, **measure(mode)}
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError, MemoryError) as error:
        # Capacity rejection is an expected benchmark result, not an isolation pass.
        return {'accepted': False, 'category': type(error).__name__,
                'wallSeconds': round(time.monotonic() - started, 3),
                'cpuMicroseconds': counters('cpu.stat')['usage_usec'] - before['usage_usec'],
                'memoryPeakBytes': int(read('memory.peak')),
                'partialOutputBytes': Path('/output/video.mp4').stat().st_size}
