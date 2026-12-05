ARG PG_IMAGE
ARG NODE_IMAGE
FROM ${PG_IMAGE} AS pin-builder
# Compiler and headers are build-only, exact direct versions from signed Debian
# metadata. Transitive package inventory is retained with the resulting object.
RUN apt-get update && apt-get install -y --no-install-recommends gcc=4:12.2.0-3 libc6-dev=2.36-9+deb12u14 libssl-dev=3.0.22-1~deb12u2 patchelf=0.14.3-1+b1 && rm -rf /var/lib/apt/lists/*
COPY libpq-peer-pin.c /build/libpq-peer-pin.c
RUN cc -std=c11 -O2 -Wall -Wextra -Werror -fPIC -shared -Wl,-z,relro,-z,now,-Bsymbolic-functions -o /build/libpq-peer-pin.so /build/libpq-peer-pin.c -lssl -lcrypto -ldl -pthread && \
    dpkg-query -W > /build/build-packages.txt && sha256sum /build/libpq-peer-pin.so > /build/peer-pin.sha256
FROM ${PG_IMAGE} AS tools
COPY --from=pin-builder /usr/bin/patchelf /usr/local/bin/patchelf
# Native clients and OpenSSL diagnostic tool, with non-glibc dependencies.
RUN mkdir -p /export/bin /export/lib && \
    cp /usr/lib/postgresql/17/bin/pg_dump /usr/lib/postgresql/17/bin/pg_restore /usr/lib/postgresql/17/bin/psql /usr/bin/openssl /export/bin/ && \
    ldd /export/bin/* | awk '/=> \// && $1 !~ /^(libc\.so|libm\.so|libpthread\.so|libdl\.so|librt\.so|libresolv\.so)/ {print $3}' | sort -u | xargs -r -I '{}' cp -L '{}' /export/lib/ && \
    for tool in pg_dump pg_restore psql; do \
      patchelf --add-needed /opt/unlink/libpq-peer-pin.so /export/bin/$tool; \
      patchelf --print-needed /export/bin/$tool | grep -Fx /opt/unlink/libpq-peer-pin.so; \
    done && sha256sum /export/bin/* > /export/native-clients.sha256
FROM ${NODE_IMAGE}
RUN mkdir -p /work /artifacts /usr/lib/ssl && chmod 0755 /usr/lib/ssl && chmod 0700 /work /artifacts && chown 10001:10001 /work /artifacts
WORKDIR /opt/unlink
COPY --from=tools /export/ /opt/pg/
COPY --from=tools --chmod=0444 /etc/ssl/openssl.cnf /usr/lib/ssl/openssl.cnf
COPY --from=pin-builder --chmod=0444 /build/libpq-peer-pin.so /build/peer-pin.sha256 /build/build-packages.txt /opt/unlink/
COPY --chmod=0444 worker.mjs /opt/unlink/worker.mjs
ENV NODE_ENV=production LD_LIBRARY_PATH=/opt/pg/lib
USER 10001:10001
ENTRYPOINT ["node", "/opt/unlink/worker.mjs"]
CMD []
