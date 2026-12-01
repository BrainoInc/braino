# Braino plugin host

The plugin host is the only process that executes third-party plugin code. It
runs WebAssembly Components implementing the canonical
`braino:plugin/plugin@0.1.0` world published by `@braino/plugin-runtime`.

Every call creates a new Wasmtime store and component instance. A guest has no
WASI environment, filesystem, clocks, random source, or sockets. Its only host
imports are configuration lookup, secret lookup, an HTTPS request broker, and a
mailer.
The broker permits only manifest-approved hosts, pins DNS to a public address,
blocks redirects and transport headers, and limits response bytes and time.
An operator can expose one exact private service, such as `ollama:11434`, via
`BRAINO_PLUGIN_LOCAL_NETWORK_HOSTS`; a plugin must independently declare the
same host before local HTTP is permitted. No other private address is opened.

The mailer sends one message over SMTP for a plugin whose manifest asks for the
`smtp` permission; Braino's own SMTP email plugin is the only one, and the
marketplace never offers a plugin that asks for it. The plugin names the server
its owner configured. The mailer refuses ports other than 25, 465, 587 and 2525,
requires TLS or STARTTLS, pins DNS to a public address and checks the
certificate against the configured name. A mail server on the private network,
such as `mailpit:1025`, must be listed in `BRAINO_PLUGIN_LOCAL_NETWORK_HOSTS`;
only such a server may use any port or no encryption.

Compiled components are cached by verified SHA-256 digest in a bounded cache.
Guest memory, secrets, configuration, fuel, and writable state are never
cached. The service also caps linear memory, tables, instances, execution fuel,
wall time, component bytes, and response bytes.

The HTTP service is private to the Braino Compose network and requires
`BRAINO_PLUGIN_HOST_API_TOKEN`. It has no published host port. Self-hosted
instances run their own host; plugin inputs, secrets, and provider responses do
not pass through Braino Cloud or another Braino instance. The application
broker, not a browser or plugin, resolves the workspace installation and its
content-addressed component from PostgreSQL before making this private call.

## Developing the host

Rust 1.100+ and the `wasm32-wasip2` target are required. The no-std echo
component is a protocol fixture and deliberately imports only the Braino host
interface. The mailer's tests send through the real SMTP plugin to a fake mail
server, so build it too.

```sh
rustup target add wasm32-wasip2
cargo build --locked --release --target wasm32-wasip2 \
  --manifest-path services/plugin-host/fixtures/echo-plugin/Cargo.toml
cargo build --locked --release --target wasm32-wasip2 \
  --manifest-path plugins/smtp/Cargo.toml
cargo test --locked --manifest-path services/plugin-host/Cargo.toml
```
