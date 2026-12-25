# syntax=docker/dockerfile:1

FROM rust:1.99.1-bookworm AS toolchain
WORKDIR /source

# Only dependency inputs belong in the cache key. The service's own version
# changes every release. Restore the real manifests before building the binary.
FROM toolchain AS recipe
COPY services/codelinker/Cargo.toml services/codelinker/Cargo.lock ./
RUN sed -i '/^name = "braino-codelinker"$/{n;s/^version = .*/version = "0.0.0"/;}' Cargo.toml Cargo.lock

FROM toolchain AS build
COPY --from=recipe /source/Cargo.toml /source/Cargo.lock ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs \
  && cargo build --locked --release && cargo clean --release -p braino-codelinker && rm -r src
COPY services/codelinker/Cargo.toml services/codelinker/Cargo.lock ./
COPY services/codelinker/src ./src
RUN cargo build --locked --release

FROM debian:bookworm-slim AS runtime
ENV PORT=8080
WORKDIR /app
COPY --from=build /source/target/release/braino-codelinker /usr/local/bin/braino-codelinker
USER 65532:65532
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=4 \
  CMD ["braino-codelinker", "healthcheck"]
ENTRYPOINT ["braino-codelinker"]
