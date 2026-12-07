use crate::{AppConfig, Invocation, InvocationResult, PluginHost, PluginHostError};
use axum::{
    extract::{DefaultBodyLimit, FromRequestParts, State},
    http::{header, request::Parts},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use std::{collections::HashMap, sync::Arc};
use subtle::ConstantTimeEq;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InvocationPayload {
    workspace_id: String,
    installation_id: String,
    plugin_id: String,
    plugin_version: String,
    artifact_digest: String,
    component_base64: String,
    capability: String,
    input_json: String,
    configuration: HashMap<String, String>,
    secrets: HashMap<String, String>,
    network_hosts: Vec<String>,
    smtp: bool,
}

impl InvocationPayload {
    fn decode(self, max_component_bytes: usize) -> Result<Invocation, PluginHostError> {
        if self.component_base64.len() > max_component_bytes.saturating_mul(2) {
            return Err(PluginHostError::new(
                "artifact_too_large",
                "plugin artifact exceeds the configured limit",
            ));
        }
        let component = STANDARD.decode(self.component_base64).map_err(|_| {
            PluginHostError::new("artifact_invalid", "plugin artifact encoding is invalid")
        })?;
        Ok(Invocation {
            workspace_id: self.workspace_id,
            installation_id: self.installation_id,
            plugin_id: self.plugin_id,
            plugin_version: self.plugin_version,
            artifact_digest: self.artifact_digest,
            component,
            capability: self.capability,
            input_json: self.input_json,
            configuration: self.configuration,
            secrets: self.secrets,
            network_hosts: self.network_hosts,
            smtp: self.smtp,
        })
    }
}

#[derive(Clone)]
struct ServiceState {
    api_token: String,
    host: PluginHost,
    max_component_bytes: usize,
}

pub fn app(config: AppConfig) -> Result<Router, PluginHostError> {
    let body_limit = config
        .host
        .max_component_bytes
        .saturating_mul(2)
        .saturating_add(1024 * 1024);
    let state = Arc::new(ServiceState {
        api_token: config.api_token,
        max_component_bytes: config.host.max_component_bytes,
        host: PluginHost::new(config.host)?,
    });
    Ok(Router::new()
        .route("/healthz", get(health))
        .route("/v1/invocations", post(invoke))
        .layer(DefaultBodyLimit::max(body_limit))
        .with_state(state))
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": true, "service": "braino-plugin-host" }))
}

async fn invoke(
    State(state): State<Arc<ServiceState>>,
    _: Authorized,
    Json(payload): Json<InvocationPayload>,
) -> Result<Json<InvocationResult>, PluginHostError> {
    let invocation = payload.decode(state.max_component_bytes)?;
    state.host.invoke(invocation).await.map(Json)
}

/// A caller holding the private token. Extracted from the headers before the
/// body extractor runs, so a caller without it is refused before a byte of its
/// body is read: the host may answer on the public internet (hosted Braino).
struct Authorized;

impl FromRequestParts<Arc<ServiceState>> for Authorized {
    type Rejection = PluginHostError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<ServiceState>,
    ) -> Result<Self, Self::Rejection> {
        let token = &state.api_token;
        let supplied = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .unwrap_or_default();
        let authorized =
            supplied.len() == token.len() && supplied.as_bytes().ct_eq(token.as_bytes()).into();
        if authorized {
            Ok(Authorized)
        } else {
            Err(PluginHostError::new("unauthorized", "unauthorized"))
        }
    }
}
