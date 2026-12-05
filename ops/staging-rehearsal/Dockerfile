ARG NODE_IMAGE=docker.io/library/node@sha256:5f8fabfed57b75127de2f584593d67a9e8c90e6b0f65652871f9ef0f759c0299
ARG CRYPTO_IMAGE=docker.io/library/postgres@sha256:40865bc877a289da75963d97d72b59633f639fc5af7a4e856bfa3714cae5b536
FROM ${CRYPTO_IMAGE} AS crypto
FROM ${NODE_IMAGE} AS builder-base
ARG LIB_ARCH=aarch64-linux-gnu
# Same Debian12/target ABI, pinned donor; CLI detection only, no host install.
COPY --from=crypto /usr/lib/${LIB_ARCH}/libssl.so.3 /usr/lib/${LIB_ARCH}/libssl.so.3
COPY --from=crypto /usr/lib/${LIB_ARCH}/libcrypto.so.3 /usr/lib/${LIB_ARCH}/libcrypto.so.3
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
COPY --chown=1000:1000 artifact/ /app/
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
USER 1000:1000
# A packaged artifact is not a staging release. Default startup must refuse NO_GO.
CMD ["node", "ops/staging-rehearsal/gate.mjs"]
