use super::CmdResult;
use crate::{cmd::StringifyErr as _, config::Config, core::handle::Handle};
use clash_verge_proxy_view::ProxyViewV1;

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::{Method, StatusCode};
use std::time::Duration;

fn delay_path(proxy_name: &str, provider_name: Option<&str>) -> String {
    let proxy = utf8_percent_encode(proxy_name, NON_ALPHANUMERIC);
    if let Some(provider) = provider_name {
        let provider = utf8_percent_encode(provider, NON_ALPHANUMERIC);
        format!("/providers/proxies/{provider}/{proxy}/healthcheck")
    } else {
        format!("/proxies/{proxy}/delay")
    }
}

fn delay_failure() -> super::CommandFailure {
    super::CommandFailure::coded("proxy_delay_unavailable", "Proxy latency test failed.")
}

async fn delay_response(response: reqwest::Response) -> CmdResult<u32> {
    match response.status() {
        StatusCode::GATEWAY_TIMEOUT => Ok(0),
        status if status.is_success() => {
            #[derive(serde::Deserialize)]
            struct Delay {
                delay: u32,
            }
            response
                .json::<Delay>()
                .await
                .map(|result| result.delay)
                .map_err(|_| delay_failure())
        }
        _ => Err(delay_failure()),
    }
}

/// The shared plugin's delay methods flatten any JSON HTTP failure to zero.
/// Preserve status at the app boundary while keeping its current Unix or
/// authenticated loopback controller context and the original time budget.
#[tauri::command]
#[specta::specta]
pub async fn measure_proxy_delay(
    proxy_name: String,
    test_url: String,
    timeout: u32,
    provider_name: Option<String>,
) -> CmdResult<u32> {
    let path = delay_path(&proxy_name, provider_name.as_deref());
    let request = Handle::mihomo()
        .load_ctx()
        .build_request(Method::GET, &path)
        .map_err(|_| delay_failure())?
        .query(&[("url", test_url), ("timeout", timeout.to_string())])
        .timeout(Duration::from_millis(u64::from(timeout)) + Duration::from_secs(5));
    match request.send().await {
        Ok(response) => delay_response(response).await,
        Err(error) if error.is_timeout() => Ok(0),
        Err(_) => Err(delay_failure()),
    }
}

/// Merges one selection pair into fresh backend state to avoid stale-list overwrites.
#[tauri::command]
#[specta::specta]
pub async fn record_selected_node(group_name: String, node: String) -> CmdResult<()> {
    crate::config::profiles::record_selected_node(&group_name, &node)
        .await
        .stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn switch_proxy_node(group_name: String, proxy_name: String, unfix: bool) -> CmdResult<()> {
    crate::feat::switch_proxy_node(&group_name, &proxy_name, unfix)
        .await
        .stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn get_proxy_view() -> CmdResult<ProxyViewV1> {
    let runtime = Config::runtime().await.latest_arc();
    let mihomo = Handle::mihomo();
    crate::feat::proxy_view::load_proxy_view(
        runtime.config.as_ref(),
        mihomo.get_proxies(),
        mihomo.get_proxy_providers(),
    )
    .await
    .stringify_err()
}

#[cfg(test)]
mod latency_tests {
    use super::*;

    #[test]
    fn latency_routes_encode_proxy_and_provider_as_individual_segments() {
        assert_eq!(delay_path("Node/a?b", None), "/proxies/Node%2Fa%3Fb/delay");
        assert_eq!(
            delay_path("Node/a?b", Some("test#provider")),
            "/providers/proxies/test%23provider/Node%2Fa%3Fb/healthcheck"
        );
    }

    #[tokio::test]
    async fn latency_response_distinguishes_unavailable_from_timeout_without_reading_errors() {
        let response =
            |status, body| reqwest::Response::from(tauri::http::Response::builder().status(status).body(body).unwrap());
        assert_eq!(delay_response(response(200, r#"{"delay":43}"#)).await, Ok(43));
        assert_eq!(
            delay_response(response(504, r#"{"message":"private response"}"#)).await,
            Ok(0)
        );
        for (status, body) in [
            (503, r#"{"message":"DNS unavailable: private response"}"#),
            (401, r#"{"message":"private session"}"#),
            (500, "other private failure"),
            (200, r#"{"unknown":123}"#),
        ] {
            let failure = delay_response(response(status, body)).await.unwrap_err();
            assert_eq!(failure.code.as_deref(), Some("proxy_delay_unavailable"));
            assert_eq!(failure.detail, "Proxy latency test failed.");
        }
    }
}

#[derive(serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AdaptiveMemberStatus {
    name: String,
    weight: Option<u16>,
    available: bool,
    share: f64,
    udp_available: bool,
    udp_share: f64,
    cooldown_remaining_ms: u32,
}

#[derive(serde::Deserialize, serde::Serialize, specta::Type)]
pub struct AdaptiveGroupStatus {
    members: Vec<AdaptiveMemberStatus>,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum AdaptiveProbeDirection {
    Download,
    Upload,
}

#[derive(serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AdaptiveProbeResult {
    bytes: u32,
    elapsed_ms: f64,
    setup_ms: f64,
    mbps: f64,
    time_limited: bool,
    applied: bool,
}

fn adaptive_path(group: &str, speed_test: bool) -> String {
    let group = utf8_percent_encode(group, NON_ALPHANUMERIC);
    let suffix = if speed_test { "/speed-test" } else { "" };
    format!("/group/{group}/adaptive{suffix}")
}

fn adaptive_failure() -> super::CommandFailure {
    super::CommandFailure::coded("adaptive_request_failed", "Adaptive load balancing request failed.")
}

fn adaptive_controller_unavailable() -> super::CommandFailure {
    super::CommandFailure::coded(
        "adaptive_controller_unavailable",
        "Unable to communicate with the speed-test controller.",
    )
}

#[tauri::command]
#[specta::specta]
pub async fn get_adaptive_group(group_name: String) -> CmdResult<Option<AdaptiveGroupStatus>> {
    let path = adaptive_path(&group_name, false);
    let response = Handle::mihomo()
        .load_ctx()
        .build_request(Method::GET, &path)
        .map_err(|_| adaptive_failure())?
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .map_err(|_| adaptive_failure())?;
    match response.status() {
        // Older cores do not expose the route; ordinary load-balance groups reject it.
        StatusCode::NOT_FOUND | StatusCode::BAD_REQUEST => Ok(None),
        status if status.is_success() => response.json().await.map(Some).map_err(|_| adaptive_failure()),
        _ => Err(adaptive_failure()),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn measure_adaptive_proxy(
    group_name: String,
    member: String,
    url: String,
    direction: AdaptiveProbeDirection,
    apply: bool,
) -> CmdResult<AdaptiveProbeResult> {
    let valid_url = url.len() <= 2048
        && reqwest::Url::parse(&url).is_ok_and(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.has_host()
                && url.username().is_empty()
                && url.password().is_none()
        });
    if !valid_url {
        return Err(super::CommandFailure::coded(
            "adaptive_target_invalid",
            "Enter an HTTP or HTTPS speed test URL without credentials.",
        ));
    }
    let path = adaptive_path(&group_name, true);
    let direction = match direction {
        AdaptiveProbeDirection::Download => "download",
        AdaptiveProbeDirection::Upload => "upload",
    };
    let response = Handle::mihomo()
        .load_ctx()
        .build_request(Method::POST, &path)
        .map_err(|_| adaptive_controller_unavailable())?
        .timeout(Duration::from_secs(26))
        .json(&serde_json::json!({ "member": member, "url": url, "direction": direction, "apply": apply }))
        .send()
        .await
        .map_err(|_| adaptive_controller_unavailable())?;
    match response.status() {
        StatusCode::CONFLICT => Err(super::CommandFailure::coded(
            "adaptive_test_busy",
            "A speed test is running or was cancelled.",
        )),
        status if status.is_success() => response.json().await.map_err(|_| adaptive_failure()),
        _ => Err(adaptive_failure()),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_adaptive_probe(group_name: String) -> CmdResult<()> {
    let path = adaptive_path(&group_name, true);
    let response = Handle::mihomo()
        .load_ctx()
        .build_request(Method::DELETE, &path)
        .map_err(|_| adaptive_failure())?
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .map_err(|_| adaptive_failure())?;
    if response.status().is_success() {
        Ok(())
    } else {
        Err(adaptive_failure())
    }
}

#[cfg(test)]
mod adaptive_tests {
    use super::*;

    #[test]
    fn adaptive_member_keeps_common_weight_and_missing_weight_distinct() {
        let mut reply = serde_json::json!({
            "name": "node", "weight": 12,
            "available": false, "share": 0.0,
            "udpAvailable": true, "udpShare": 0.7,
            "cooldownRemainingMs": 10
        });
        let weight = serde_json::from_value::<AdaptiveMemberStatus>(reply.clone()).unwrap();
        assert_eq!(weight.weight, Some(12));
        assert_eq!(serde_json::to_value(weight).unwrap()["weight"], 12);
        reply.as_object_mut().unwrap().remove("weight");
        let absent = serde_json::from_value::<AdaptiveMemberStatus>(reply).unwrap();
        assert_eq!(absent.weight, None);
        assert!(serde_json::to_value(absent).unwrap()["weight"].is_null());
    }

    #[test]
    fn adaptive_group_names_cannot_change_the_controller_route() {
        assert_eq!(
            adaptive_path("東京/a?b", true),
            "/group/%E6%9D%B1%E4%BA%AC%2Fa%3Fb/adaptive/speed-test"
        );
        assert_eq!(adaptive_path("group", false), "/group/group/adaptive");
    }
}
