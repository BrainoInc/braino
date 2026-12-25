# syntax=docker/dockerfile:1

FROM rust:1.100.0-bookworm AS toolchain
WORKDIR /source/services/plugin-host

# Only dependency inputs belong in the cache key. The service's own version
# changes every release. Restore the real manifests before building the binary.
FROM toolchain AS recipe
COPY services/plugin-host/Cargo.toml services/plugin-host/Cargo.lock ./
RUN sed -i '/^name = "braino-plugin-host"$/{n;s/^version = .*/version = "0.0.0"/;}' Cargo.toml Cargo.lock

FROM toolchain AS build
COPY --from=recipe /source/services/plugin-host/Cargo.toml /source/services/plugin-host/Cargo.lock ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs \
  && cargo build --locked --release && cargo clean --release -p braino-plugin-host && rm -r src
COPY services/plugin-host/Cargo.toml services/plugin-host/Cargo.lock ./
COPY services/plugin-host/src ./src
COPY packages/plugin-runtime/wit /source/packages/plugin-runtime/wit
RUN cargo build --locked --release

FROM debian:bookworm-slim AS runtime
ENV PORT=8080
WORKDIR /app
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /source/services/plugin-host/target/release/braino-plugin-host /usr/local/bin/braino-plugin-host
USER 65532:65532
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=4 \
  CMD ["braino-plugin-host", "healthcheck"]
ENTRYPOINT ["braino-plugin-host"]
