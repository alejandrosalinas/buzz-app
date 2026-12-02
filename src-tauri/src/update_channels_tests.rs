use base64::{engine::general_purpose::STANDARD, Engine};
use bytes::Bytes;
use http_body_util::Full;
use hyper::{body::Incoming, server::conn::http1, service::service_fn, Request, Response};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use std::{
    convert::Infallible,
    future::ready,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{
    ipc::{CallbackFn, InvokeResponse},
    test::{mock_builder, INVOKE_KEY},
    webview::InvokeRequest,
    WebviewUrl, WebviewWindowBuilder,
};

// The tauri-plugin-updater 2.14.1 offline test vector signs the bytes `test`
// with a throwaway key for version 2.0.0.
const PUBLIC_KEY: &str = concat!(
    "untrusted comment: minisign public key: A49EF4746FA6E6D7\n",
    "RWTX5qZvdPSepDGWg2bz8n6ArQnBMwgQK1geVosorcbLzcunD+KJ+cYe",
);
const SIGNATURE: &str = concat!(
    "untrusted comment: signature from tauri secret key\n",
    "RUTX5qZvdPSepPF2zsjvP/L/TQtBLRnWRvaq+4omK1UEugtQp/USrGiI1v762sDy3id3aor7bRC9ETyeot6lMHHrWoZ5hjUM1Qc=\n",
    "trusted comment: timestamp:1791649051\tfile:payload\tversion:2.0.0\n",
    "DDq2CLOEl5cQmC2eJRHlnZPVViOZsu1CjpPKQoei4A/XBfkDqGO0B+QMrcrHgEQ5qV3mne75tdFWhJpqUXh9AA==",
);

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn selected_update_feed_returns_only_newer_releases_with_downloadable_resources() {
    let cert = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
    let key = rustls::pki_types::PrivateKeyDer::Pkcs8(cert.signing_key.serialize_der().into());
    let tls = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_no_client_auth()
    .with_single_cert(vec![cert.cert.der().clone()], key)
    .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(tls));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("https://{}", listener.local_addr().unwrap());
    let artifact = format!("{origin}/artifact");
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = requests.clone();
    let download_url = artifact.clone();
    tokio::spawn(async move {
        let signature = STANDARD.encode(SIGNATURE);
        loop {
            let (tcp, _) = listener.accept().await.unwrap();
            let tls = acceptor.accept(tcp).await.unwrap();
            let service = service_fn(|request: Request<Incoming>| {
                let path = request.uri().path();
                seen.lock().unwrap().push(path.to_owned());
                let mut response = Response::builder();
                let body = match path {
                    "/artifact" => Bytes::from_static(b"test"),
                    "/stable" | "/equal" | "/beta" => {
                        let version = match path {
                            "/stable" => "0.9.0",
                            "/equal" => "1.0.0",
                            _ => "2.0.0",
                        };
                        response = response.header("content-type", "application/json");
                        Bytes::from(
                            json!({ "version": version, "url": download_url, "signature": signature })
                                .to_string(),
                        )
                    }
                    _ => {
                        response = response.status(404);
                        Bytes::new()
                    }
                };
                ready(Ok::<_, Infallible>(response.body(Full::new(body)).unwrap()))
            });
            http1::Builder::new()
                .keep_alive(false)
                .serve_connection(TokioIo::new(tls), service)
                .await
                .unwrap();
        }
    });

    let stable = format!("{origin}/stable");
    let channels = json!([
        { "id": "stable", "label": "Stable", "endpoint": stable },
        { "id": "equal", "label": "Equal", "endpoint": format!("{origin}/equal") },
        { "id": "beta", "label": "Beta", "endpoint": format!("{origin}/beta") },
    ]);
    let config = super::parse(Some(&channels.to_string()), Some(&stable), true).unwrap();
    let mut context = crate::app_context();
    context.package_info_mut().version = "1.0.0".parse().unwrap();
    context.config_mut().plugins.0.insert(
        "updater".into(),
        json!({
            "endpoints": [stable],
            "pubkey": STANDARD.encode(PUBLIC_KEY),
            "dangerousAcceptInvalidCerts": true,
            "allowDowngrades": true,
            "requireSignedVersion": true,
        }),
    );
    let app = mock_builder()
        .manage(config)
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(crate::commands())
        .build(context)
        .unwrap();
    let view = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
        .build()
        .unwrap();
    let invoke = |command: &str, body: Value| -> Result<Value, Value> {
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        view.as_ref().clone().on_message(
            InvokeRequest {
                cmd: command.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: view.url().unwrap(),
                body: body.into(),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
            Box::new(move |_, _, response, _, _| {
                let _ = send.send(response);
            }),
        );
        match receive.recv_timeout(Duration::from_secs(5)) {
            Ok(InvokeResponse::Ok(body)) => Ok(body.deserialize().unwrap()),
            Ok(InvokeResponse::Err(error)) => Err(error.0),
            Err(error) => panic!("{command} did not return a response: {error}"),
        }
    };
    let check = |channel: &str| invoke("update_channel_check", json!({ "channel": channel }));
    assert!(check(&artifact).is_err());
    assert_eq!(check("stable").unwrap(), Value::Null);
    assert_eq!(check("equal").unwrap(), Value::Null);
    let update = check("beta").unwrap();
    assert_eq!(update["currentVersion"], "1.0.0");
    assert_eq!(update["version"], "2.0.0");

    let rid = update["rid"].as_u64().unwrap();
    let download = || {
        invoke(
            "plugin:updater|download",
            json!({ "rid": rid, "onEvent": "__CHANNEL__:2", "timeout": 5_000 }),
        )
    };
    let bytes_rid = download().unwrap().as_u64().unwrap();
    for resource in [bytes_rid, rid] {
        invoke("plugin:resources|close", json!({ "rid": resource })).unwrap();
    }
    assert!(download().is_err());
    assert_eq!(
        *requests.lock().unwrap(),
        ["/stable", "/equal", "/beta", "/artifact"]
    );
}
