ARG PG_IMAGE
FROM ${PG_IMAGE} AS runtime-files
# Keep the already qualified, supported libpq 18 branch, rather than silently
# accepting the donor's unrelated default client-major upgrade to 19.
RUN apt-get update && apt-get install -y --no-install-recommends --allow-downgrades libpq5=18.7-1.pgdg13+2 && \
    rm -rf /var/lib/apt/lists/* && \
    rm -f /usr/local/bin/gosu /etc/ssl/private/ssl-cert-snakeoil.key /etc/ssl/certs/ssl-cert-snakeoil.pem && \
    ! test -e /usr/local/bin/gosu && ! test -e /etc/ssl/private/ssl-cert-snakeoil.key && \
    ! getent passwd 10001 && ! getent group 10001 && \
    printf 'unlink:x:10001:10001:Unlink isolated database:/nonexistent:/usr/sbin/nologin\n' >> /etc/passwd && \
    printf 'unlink:x:10001:\n' >> /etc/group && \
    dpkg-query -W > /usr/local/share/unlink-runtime-packages.txt
# A later rm layer would still ship the original private key. Rebase the cleaned
# filesystem onto scratch so none of the donor's lower layers enter this image.
FROM scratch
COPY --from=runtime-files / /
COPY postgresql.conf pg_hba.conf /etc/unlink/
COPY --chmod=0555 database-entrypoint.sh /usr/local/bin/unlink-database
USER 10001:10001
ENV PGDATA=/var/lib/postgresql/data/pgdata PG_MAJOR=17 PG_VERSION=17.12-1.pgdg13+1 LANG=en_US.utf8
ENV PATH=/usr/lib/postgresql/17/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENTRYPOINT ["/usr/local/bin/unlink-database"]
CMD []
