"""Strict MP4/H.264/AAC local pipeline; invoked after kernel-policy preflight."""
from fractions import Fraction
import hashlib
import json
import math
from pathlib import Path
import time
from probe import command, counters, read

LIMITS = {'inputBytes': 8388608, 'duration': 10.1, 'pixels': 921600, 'dimension': 1280,
          'fps': 30, 'outputBytes': 16777216, 'posterBytes': 5242880, 'outputPixels': 230400}
PROBE = ['ffprobe', '-v', 'error', '-threads', '1', '-protocol_whitelist', 'file',
         '-format_whitelist', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0',
         '-show_streams', '-show_format', '-of', 'json']


def inspect(path, output=False):
    info = json.loads(command(PROBE + [str(path)]))
    streams = info['streams']
    assert 1 <= len(streams) <= 2
    videos = [s for s in streams if s['codec_type'] == 'video']
    audio = [s for s in streams if s['codec_type'] == 'audio']
    assert len(videos) == 1 and len(audio) <= 1 and len(videos) + len(audio) == len(streams)
    video = videos[0]
    assert video['codec_name'] == 'h264' and video['pix_fmt'] == 'yuv420p'
    assert not video.get('disposition', {}).get('attached_pic')
    assert not video.get('side_data_list')
    width, height = int(video['width']), int(video['height'])
    assert 2 <= width <= (640 if output else 1280) and 2 <= height <= (640 if output else 1280)
    assert width * height <= (230400 if output else 921600)
    for field in ['avg_frame_rate', 'r_frame_rate']:
        fps = Fraction(video[field])
        assert 0 < fps <= 30
    duration = float(info['format']['duration'])
    assert math.isfinite(duration) and 0 < duration <= 10.1
    if 'nb_frames' in video:
        assert 0 < int(video['nb_frames']) <= 303
    for stream in audio:
        assert stream['codec_name'] == 'aac' and stream.get('profile') == 'LC'
        assert 1 <= int(stream['channels']) <= 2 and 8000 <= int(stream['sample_rate']) <= 48000
    if output:
        assert set(info['format'].get('tags', {})) <= {'major_brand', 'minor_version', 'compatible_brands', 'encoder'}
        assert all(set(s.get('tags', {})) <= {'language', 'handler_name', 'vendor_id', 'encoder'} for s in streams)
    return {'width': width, 'height': height, 'durationMs': math.ceil(duration * 1000), 'hasAudio': bool(audio)}


def run():
    source = Path('/input/source.mp4')
    assert source.is_file() and 0 < source.stat().st_size <= LIMITS['inputBytes']
    with source.open('rb') as file:
        header = file.read(32)
    assert header[4:8] == b'ftyp' and header[8:12] in [b'isom', b'iso2', b'avc1', b'mp41', b'mp42']
    started = time.monotonic()
    cpu = counters('cpu.stat')['usage_usec']
    info = inspect(source)
    scale = min(1, 640 / info['width'], 640 / info['height'], math.sqrt(230400 / (info['width'] * info['height'])))
    width = max(2, int(info['width'] * scale) // 2 * 2)
    height = max(2, int(info['height'] * scale) // 2 * 2)
    command(['ffmpeg', '-v', 'error', '-xerror', '-nostdin', '-threads', '1', '-filter_threads', '1',
             '-protocol_whitelist', 'file', '-format_whitelist', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0',
             '-noautorotate', '-i', str(source), '-map', '0:v:0', '-map', '0:a:0?',
             '-map_metadata', '-1', '-map_metadata:s', '-1', '-map_chapters', '-1', '-vf', f'scale={width}:{height}',
             '-r', '30', '-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast', '-crf', '28',
             '-maxrate', '1500k', '-bufsize', '1500k', '-pix_fmt', 'yuv420p', '-a53cc', '0', '-udu_sei', '0',
             '-bsf:v', 'filter_units=remove_types=6', '-c:a', 'aac', '-b:a', '96k',
             '-ar', '48000', '-ac', '2', '-movflags', '+faststart', '-y', '/output/video.mp4'])
    output = Path('/output/video.mp4')
    assert 0 < output.stat().st_size <= LIMITS['outputBytes']
    verified = inspect(output, output=True)
    assert verified['hasAudio'] == info['hasAudio']
    command(['ffmpeg', '-v', 'error', '-xerror', '-nostdin', '-threads', '1', '-filter_threads', '1',
             '-i', str(output), '-map', '0:v:0', '-frames:v', '1', '-c:v', 'png', '-threads', '1',
             '-update', '1', '-map_metadata', '-1', '-y', '/output/poster.png'])
    poster = Path('/output/poster.png')
    assert 0 < poster.stat().st_size <= LIMITS['posterBytes'] and poster.read_bytes()[:8] == b'\x89PNG\r\n\x1a\n'
    command(['ffmpeg', '-v', 'error', '-xerror', '-nostdin', '-threads', '1', '-protocol_whitelist', 'file',
             '-i', str(output), '-map', '0:v:0', '-map', '0:a:0?', '-f', 'null', '-'])
    return {**verified, 'bytes': output.stat().st_size, 'posterBytes': poster.stat().st_size,
            'sha256': hashlib.sha256(output.read_bytes()).hexdigest(), 'posterSha256': hashlib.sha256(poster.read_bytes()).hexdigest(),
            'metrics': {'wallSeconds': round(time.monotonic() - started, 3),
                        'cpuMicroseconds': counters('cpu.stat')['usage_usec'] - cpu,
                        'memoryPeakBytes': int(read('memory.peak'))}}
