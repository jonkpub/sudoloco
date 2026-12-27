use serde::Deserialize;
use sudoloco_protocol::{secret::SecretIpcRequest, secret::SecretIpcResponse, AgentIpcMessage};

#[derive(Deserialize)]
struct IpcContract {
    contract: String,
    agent_ipc_messages: Vec<AgentVector>,
    #[serde(default)]
    secret_ipc_messages: Vec<AgentVector>,
}

#[derive(Deserialize)]
struct AgentVector {
    name: String,
    json: serde_json::Value,
}

#[test]
fn agent_ipc_round_trips_v1_contract_vectors() {
    let raw = include_str!("../../../contracts/v1/ipc-vectors.json");
    let contract: IpcContract = serde_json::from_str(raw).expect("valid ipc-vectors.json");
    assert_eq!(contract.contract, "sudoloco-ipc-v1");

    for vec in &contract.agent_ipc_messages {
        let msg: AgentIpcMessage = serde_json::from_value(vec.json.clone())
            .unwrap_or_else(|e| panic!("vector {} failed to deserialize: {e}", vec.name));
        let reencoded = serde_json::to_value(&msg)
            .unwrap_or_else(|e| panic!("vector {} failed to serialize: {e}", vec.name));
        assert_eq!(reencoded, vec.json, "vector {} round-trip mismatch", vec.name);
    }

    for vec in &contract.secret_ipc_messages {
        if vec.json.get("type").and_then(|v| v.as_str()) == Some("release") {
            let msg: SecretIpcRequest = serde_json::from_value(vec.json.clone())
                .unwrap_or_else(|e| panic!("vector {} failed to deserialize: {e}", vec.name));
            let reencoded = serde_json::to_value(&msg)
                .unwrap_or_else(|e| panic!("vector {} failed to serialize: {e}", vec.name));
            assert_eq!(reencoded, vec.json, "vector {} round-trip mismatch", vec.name);
        } else {
            let msg: SecretIpcResponse = serde_json::from_value(vec.json.clone())
                .unwrap_or_else(|e| panic!("vector {} failed to deserialize: {e}", vec.name));
            let reencoded = serde_json::to_value(&msg)
                .unwrap_or_else(|e| panic!("vector {} failed to serialize: {e}", vec.name));
            assert_eq!(reencoded, vec.json, "vector {} round-trip mismatch", vec.name);
        }
    }
}
