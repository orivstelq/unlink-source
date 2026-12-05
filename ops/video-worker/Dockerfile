FROM docker.io/library/debian:trixie-20261104-slim@sha256:24a01011d10eba3a023bc8585b9650b8b29021240d4217c05b905e09ef4a5232

# Immutable Debian snapshots; archive signatures remain mandatory.
RUN rm -f /etc/apt/sources.list.d/debian.sources \
 && printf '%s\n' \
   'deb [check-valid-until=no signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://snapshot.debian.org/archive/debian/20261113T000000Z/ trixie main' \
   'deb [check-valid-until=no signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://snapshot.debian.org/archive/debian-security/20261113T000000Z/ trixie-security main' \
   > /etc/apt/sources.list \
 && apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=20 update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ffmpeg=7:7.1.5-0+deb13u1 python3=3.13.5-1 libseccomp2=2.6.0-2 \
 && python3 -c 'import resource, fcntl, hashlib, socket, subprocess' \
 && mkdir -p /opt/unlinked /input /output \
 && touch /input/source.mp4 /output/video.mp4 /output/poster.png \
 && dpkg-query -W -f='${Package}=${Version}\n' > /opt/unlinked/packages.txt \
 && sha256sum /usr/bin/ffmpeg /usr/bin/ffprobe /usr/bin/python3* > /opt/unlinked/binaries.sha256 \
 && rm -rf /var/lib/apt/lists/*
COPY probe.py /opt/unlinked/probe.py
COPY capacity.py /opt/unlinked/capacity.py
COPY transcode.py /opt/unlinked/transcode.py
ENV HOME=/tmp LANG=C.UTF-8 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
USER 65532:65532
WORKDIR /tmp
ENTRYPOINT ["/usr/bin/python3", "/opt/unlinked/probe.py"]
