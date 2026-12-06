//! 真实 loopback HTTP：知识正文边界、JSON 转义、流式预算与普通路由隔离。

use super::*;
use std::io::{Read, Write};
use std::net::TcpStream;

struct RestFixture {
    db: Arc<Db>,
    port: u16,
    token: String,
}

impl RestFixture {
    fn new() -> Self {
        let _ = stop();
        let db = Arc::new(Db::open_in_memory().unwrap());
        let agent = auth::create_agent(&db, "knowledge-transport", "传输边界测试").unwrap();
        auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
        for capability in ["knowledge.read", "knowledge.write"] {
            crate::mcp::permissions::grant(&db, &agent.info.id, capability, "").unwrap();
        }
        let port = crate::agent_access::tests_v82_rest::start_rest(&db);
        Self {
            db,
            port,
            token: agent.token,
        }
    }

    fn request(&self, method: &str, path: &str, body: &[u8], chunked: bool) -> (u16, Value) {
        let mut stream = self.connect();
        let framing = if chunked {
            "Transfer-Encoding: chunked".to_string()
        } else {
            format!("Content-Length: {}", body.len())
        };
        write!(stream, "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\n{framing}\r\nConnection: close\r\n\r\n", self.token).unwrap();
        if chunked {
            for chunk in body.chunks(64 * 1024) {
                write!(stream, "{:x}\r\n", chunk.len()).unwrap();
                stream.write_all(chunk).unwrap();
                stream.write_all(b"\r\n").unwrap();
            }
            stream.write_all(b"0\r\n\r\n").unwrap();
        } else {
            stream.write_all(body).unwrap();
        }
        read_response(&mut stream)
    }

    fn connect(&self) -> TcpStream {
        let stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(15)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(15)))
            .unwrap();
        stream
    }

    fn content(&self, id: &str) -> (String, i64) {
        self.db
            .with_read(|conn| {
                let content = conn.query_row(
                    "SELECT content FROM knowledge_documents WHERE id=?1",
                    [id],
                    |row| row.get(0),
                )?;
                let (revision, _, _) = store::read_revision(conn, "knowledge", id)?;
                Ok((content, revision))
            })
            .unwrap()
    }
}

impl Drop for RestFixture {
    fn drop(&mut self) {
        let _ = stop();
    }
}

fn read_response(stream: &mut TcpStream) -> (u16, Value) {
    let mut bytes = Vec::new();
    stream.read_to_end(&mut bytes).unwrap();
    let raw = String::from_utf8(bytes).unwrap();
    let (head, body) = raw.split_once("\r\n\r\n").unwrap();
    let status = head.split_whitespace().nth(1).unwrap().parse().unwrap();
    (status, serde_json::from_str(body).unwrap())
}

#[test]
fn knowledge_transport_accepts_2mib_escaped_create_and_utf8_patch() {
    let _serial = crate::agent_access::tests_v82_rest::serial();
    let fixture = RestFixture::new();
    let max = crate::capability::MAX_DOCUMENT_BYTES;
    // 合法 JSON 可把每个 ASCII 字节写成 \uXXXX，实际帧超过 12MiB。
    let body = format!(
        "{{\"title\":\"边界\",\"content\":\"{}\"}}",
        "\\u0061".repeat(max)
    );
    let (status, created) = fixture.request("POST", "/api/v1/knowledge", body.as_bytes(), true);
    assert_eq!(status, 201);
    assert_eq!(created["success"], true);
    let id = created["data"]["id"].as_str().unwrap();
    let revision = created["data"]["revision"].as_i64().unwrap();
    assert!(fixture.content(id).0 == "a".repeat(max), "正文必须完整落库");

    let utf8 = format!("{}{}", "界".repeat(max / 3), "b".repeat(max % 3));
    let body = serde_json::to_vec(&json!({"content":utf8})).unwrap();
    let path = format!("/api/v1/knowledge/{id}?base_revision={revision}");
    let (status, updated) = fixture.request("PATCH", &path, &body, false);
    assert_eq!(status, 200);
    assert_eq!(updated["success"], true);
    assert!(
        fixture.content(id).0 == utf8,
        "按 UTF-8 字节边界更新应完整落库"
    );
}

#[test]
fn knowledge_transport_rejects_oversize_body_in_business_without_mutation() {
    let _serial = crate::agent_access::tests_v82_rest::serial();
    let fixture = RestFixture::new();
    let body = serde_json::to_vec(&json!({"title":"原文", "content":"original"})).unwrap();
    let (_, created) = fixture.request("POST", "/api/v1/knowledge", &body, false);
    let id = created["data"]["id"].as_str().unwrap();
    let before = fixture.content(id);
    let too_large = "z".repeat(crate::capability::MAX_DOCUMENT_BYTES + 1);
    for (method, path, body) in [
        (
            "POST",
            "/api/v1/knowledge".to_string(),
            json!({"title":"超限", "content":too_large}),
        ),
        (
            "PATCH",
            format!("/api/v1/knowledge/{id}?base_revision={}", before.1),
            json!({"content":too_large}),
        ),
    ] {
        let (status, response) =
            fixture.request(method, &path, &serde_json::to_vec(&body).unwrap(), false);
        assert_eq!(status, 400, "必须抵达业务验证，不应被普通帧预算拦截");
        assert_eq!(response["error"]["code"], "VALIDATION");
        assert!(response["error"]["message"]
            .as_str()
            .unwrap()
            .contains("2097152"));
        assert!(response["data"].is_null());
    }
    assert!(
        fixture.content(id) == before,
        "超限更新不改变正文或 revision"
    );
    let count = fixture
        .db
        .with_read(|conn| {
            Ok(
                conn.query_row("SELECT COUNT(*) FROM knowledge_documents", [], |row| {
                    row.get::<_, i64>(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(count, 1, "超限创建不得新增文档");
}

#[test]
fn knowledge_transport_keeps_exact_route_limits_and_authentication() {
    let _serial = crate::agent_access::tests_v82_rest::serial();
    let fixture = RestFixture::new();
    let knowledge_max = crate::capability::MAX_DOCUMENT_BYTES * 6 + MAX_BODY;
    for (method, path, max_body, expected_status, token) in [
        (
            "POST",
            "/api/v1/tasks",
            MAX_BODY,
            413,
            fixture.token.as_str(),
        ),
        (
            "GET",
            "/api/v1/knowledge/id",
            MAX_BODY,
            413,
            fixture.token.as_str(),
        ),
        (
            "POST",
            "/api/v1/knowledge/search",
            MAX_BODY,
            413,
            fixture.token.as_str(),
        ),
        (
            "PATCH",
            "/api/v1/knowledge/id/extra",
            MAX_BODY,
            413,
            fixture.token.as_str(),
        ),
        (
            "POST",
            "/api/v1/knowledge",
            knowledge_max,
            413,
            fixture.token.as_str(),
        ),
        (
            "POST",
            "/api/v1/knowledge/",
            knowledge_max,
            413,
            fixture.token.as_str(),
        ),
        (
            "PATCH",
            "/api/v1/knowledge/id",
            knowledge_max,
            413,
            fixture.token.as_str(),
        ),
        (
            "PATCH",
            "/api/v1/knowledge/id/",
            knowledge_max,
            413,
            fixture.token.as_str(),
        ),
        (
            "POST",
            "/api/v1/knowledge",
            knowledge_max,
            401,
            "invalid-token",
        ),
    ] {
        let mut stream = fixture.connect();
        write!(stream, "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", max_body + 1).unwrap();
        let (status, response) = read_response(&mut stream);
        assert_eq!(status, expected_status, "只发头部即可拒绝：{method} {path}");
        if status == 413 {
            let message = response["error"]["message"].as_str().unwrap();
            assert!(message.contains(&max_body.to_string()));
            if max_body == knowledge_max {
                assert!(message.contains("2097152"));
            }
        }
    }
}
