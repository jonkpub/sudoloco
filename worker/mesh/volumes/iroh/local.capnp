using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "main", worker = (
    modules = [
        (name="local.mjs",esModule=embed "local.mjs"),
        (name="probe.js",esModule=embed "probe.js"),
        (name="probe_bg.wasm",wasm=embed "probe_bg.wasm")
    ],
    compatibilityDate="2026-06-01",
    bindings=[(name="HELLO",durableObjectNamespace=(className="Hello"))],
    durableObjectNamespaces=[(className="Hello",uniqueKey="sl-local-do-test-iroh")],
    durableObjectStorage=(inMemory = void)
  ))],
  sockets = [(name="http", address="127.0.0.1:18952", http=(), service="main")]
);
