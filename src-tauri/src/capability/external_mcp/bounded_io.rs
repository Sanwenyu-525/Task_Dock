//! stdio 读取预算；有界队列通过背压保留正常突发，不丢弃协议帧。

use std::io::{self, BufRead};
use std::sync::mpsc::SyncSender;

pub(crate) type OutputFrame = Result<String, String>;

/// 上限按线上字节计算（含换行）；先检查再扩展缓冲，EOF仍接受最后一行。
pub(crate) fn read_line_limited(
    reader: &mut impl BufRead,
    limit: usize,
    bytes: &mut Vec<u8>,
) -> io::Result<bool> {
    bytes.clear();
    loop {
        let chunk = reader.fill_buf()?;
        if chunk.is_empty() {
            break;
        }
        let take = chunk
            .iter()
            .position(|byte| *byte == b'\n')
            .map_or(chunk.len(), |index| index + 1);
        if take > limit.saturating_sub(bytes.len()) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "MCP_STDIO_LINE_LIMIT",
            ));
        }
        bytes.extend_from_slice(&chunk[..take]);
        reader.consume(take);
        if bytes.last() == Some(&b'\n') {
            break;
        }
    }
    if bytes.is_empty() {
        return Ok(false);
    }
    Ok(true)
}

/// stderr是诊断文本：长行只保留有界前缀并流式排空，不让正常日志阻断协议。
pub(crate) fn read_stderr_line(
    reader: &mut impl BufRead,
    limit: usize,
    bytes: &mut Vec<u8>,
) -> io::Result<(bool, bool)> {
    match read_line_limited(reader, limit, bytes) {
        Ok(read) => Ok((read, false)),
        Err(error) if error.to_string() == "MCP_STDIO_LINE_LIMIT" => {
            // 超限块尚未consume：先补齐可保留前缀，再排空余下字节。
            let remaining = limit.saturating_sub(bytes.len());
            if remaining > 0 {
                let chunk = reader.fill_buf()?;
                let take = remaining.min(chunk.len());
                bytes.extend_from_slice(&chunk[..take]);
                reader.consume(take);
            }
            loop {
                let chunk = reader.fill_buf()?;
                if chunk.is_empty() {
                    break;
                }
                let newline = chunk.iter().position(|byte| *byte == b'\n');
                let take = newline.map_or(chunk.len(), |index| index + 1);
                reader.consume(take);
                if newline.is_some() {
                    break;
                }
            }
            Ok((true, true))
        }
        Err(error) => Err(error),
    }
}

pub(crate) fn pump_stdout(mut reader: impl BufRead, tx: SyncSender<OutputFrame>, limit: usize) {
    let mut bytes = Vec::new();
    loop {
        match read_line_limited(&mut reader, limit, &mut bytes) {
            Ok(false) => {
                // stderr仍可能打开；显式EOF按顺序排在已读取响应后，避免等待到deadline。
                let _ = tx.send(Err(
                    "MCP_STDIO_STDOUT_CLOSED: MCP Server已关闭标准输出".into()
                ));
                break;
            }
            Ok(true) => {
                let mut line = match std::str::from_utf8(&bytes) {
                    Ok(line) => line.to_string(),
                    Err(_) => {
                        let _ = tx.send(Err("MCP_STDIO_INVALID_UTF8: stdout不是合法UTF-8".into()));
                        break;
                    }
                };
                if line.ends_with('\n') {
                    line.pop();
                    if line.ends_with('\r') {
                        line.pop();
                    }
                }
                // 保留协议帧顺序；Session Drop不join reader，receiver释放会解除背压。
                if tx.send(Ok(line)).is_err() {
                    break;
                }
            }
            Err(error) => {
                let _ = tx.send(Err(format!("MCP stdout读取失败: {error}")));
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufReader, Cursor, Read};
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn lines_accept_exact_limit_crlf_unicode_and_unterminated_eof() {
        let mut reader = Cursor::new("1234567\n中文\r\nlast".as_bytes());
        let mut bytes = Vec::new();
        assert!(read_line_limited(&mut reader, 8, &mut bytes).unwrap());
        assert_eq!(bytes, b"1234567\n");
        assert!(read_line_limited(&mut reader, 8, &mut bytes).unwrap());
        assert_eq!(std::str::from_utf8(&bytes).unwrap(), "中文\r\n");
        assert!(read_line_limited(&mut reader, 8, &mut bytes).unwrap());
        assert_eq!(bytes, b"last");
        assert!(!read_line_limited(&mut reader, 8, &mut bytes).unwrap());
    }

    #[test]
    fn oversized_lines_are_rejected_before_extending_past_limit() {
        let mut reader = BufReader::with_capacity(4, Cursor::new(b"123456789"));
        let mut bytes = Vec::new();
        let error = read_line_limited(&mut reader, 8, &mut bytes).unwrap_err();
        assert!(error.to_string().contains("MCP_STDIO_LINE_LIMIT"));
        assert_eq!(bytes.len(), 8);
    }

    #[test]
    fn diagnostic_long_lines_are_drained_and_local_encoding_is_kept_as_data() {
        let mut reader = BufReader::with_capacity(4, Cursor::new(b"123456789012\n\xff\nnext\n"));
        let mut bytes = Vec::new();
        assert_eq!(
            read_stderr_line(&mut reader, 8, &mut bytes).unwrap(),
            (true, true)
        );
        assert!(bytes.len() <= 8);
        assert_eq!(
            read_stderr_line(&mut reader, 8, &mut bytes).unwrap(),
            (true, false)
        );
        assert!(String::from_utf8_lossy(&bytes).contains('\u{fffd}'));
        assert_eq!(
            read_stderr_line(&mut reader, 8, &mut bytes).unwrap(),
            (true, false)
        );
        assert_eq!(bytes, b"next\n");
        assert_eq!(
            read_stderr_line(&mut reader, 8, &mut bytes).unwrap(),
            (false, false)
        );
    }

    #[test]
    fn diagnostic_prefix_is_exact_when_the_first_block_exceeds_the_limit() {
        let mut reader = Cursor::new(b"abcdefghij\nok\n");
        let mut bytes = Vec::new();
        assert_eq!(
            read_stderr_line(&mut reader, 4, &mut bytes).unwrap(),
            (true, true)
        );
        assert_eq!(bytes, b"abcd");
        assert_eq!(
            read_stderr_line(&mut reader, 4, &mut bytes).unwrap(),
            (true, false)
        );
        assert_eq!(bytes, b"ok\n");

        let mut unterminated = Cursor::new(b"abcdefghij");
        assert_eq!(
            read_stderr_line(&mut unterminated, 4, &mut bytes).unwrap(),
            (true, true)
        );
        assert_eq!(bytes, b"abcd");
        assert_eq!(
            read_stderr_line(&mut unterminated, 4, &mut bytes).unwrap(),
            (false, false)
        );
    }

    #[test]
    fn valid_response_precedes_a_later_invalid_utf8_line() {
        let (tx, rx) = mpsc::sync_channel(2);
        pump_stdout(Cursor::new(b"response\n\xff\n"), tx, 16);
        assert_eq!(rx.recv().unwrap().unwrap(), "response");
        assert!(rx
            .recv()
            .unwrap()
            .unwrap_err()
            .contains("MCP_STDIO_INVALID_UTF8"));
    }

    #[test]
    fn valid_response_precedes_a_later_read_failure() {
        struct ReadFailure;
        impl Read for ReadFailure {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::other("fixture read failure"))
            }
        }
        impl BufRead for ReadFailure {
            fn fill_buf(&mut self) -> io::Result<&[u8]> {
                Err(io::Error::other("fixture read failure"))
            }
            fn consume(&mut self, _: usize) {}
        }
        let (tx, rx) = mpsc::sync_channel(2);
        pump_stdout(Cursor::new(b"response\n").chain(ReadFailure), tx, 16);
        assert_eq!(rx.recv().unwrap().unwrap(), "response");
        assert!(rx
            .recv()
            .unwrap()
            .unwrap_err()
            .contains("fixture read failure"));
    }

    #[test]
    fn invalid_protocol_utf8_reports_error_without_returning_partial_json() {
        let (tx, rx) = mpsc::sync_channel(1);
        pump_stdout(Cursor::new([0xff, b'\n']), tx, 8);
        assert!(rx
            .recv()
            .unwrap()
            .unwrap_err()
            .contains("MCP_STDIO_INVALID_UTF8"));
    }

    #[test]
    fn a_small_queue_backpressures_without_losing_normal_burst_frames() {
        let (tx, rx) = mpsc::sync_channel(1);
        let (done_tx, done_rx) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            pump_stdout(Cursor::new(b"notice\r\nnotice2\nresponse\n"), tx, 16);
            done_tx.send(()).unwrap();
        });
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap(),
            "notice"
        );
        assert!(matches!(done_rx.try_recv(), Err(mpsc::TryRecvError::Empty)));
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap(),
            "notice2"
        );
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap(),
            "response"
        );
        assert!(rx
            .recv_timeout(Duration::from_secs(1))
            .unwrap()
            .unwrap_err()
            .contains("MCP_STDIO_STDOUT_CLOSED"));
        done_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        worker.join().unwrap();
    }

    #[test]
    fn dropping_receiver_releases_a_backpressured_reader() {
        let (tx, rx) = mpsc::sync_channel(1);
        let (done_tx, done_rx) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            pump_stdout(Cursor::new(b"one\ntwo\nthree\n"), tx, 8);
            done_tx.send(()).unwrap();
        });
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap(),
            "one"
        );
        drop(rx);
        done_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        worker.join().unwrap();
    }

    #[test]
    fn a_read_error_is_visible_and_wakes_an_empty_receiver() {
        let (tx, rx) = mpsc::sync_channel(1);
        let worker = std::thread::spawn(move || pump_stdout(Cursor::new(b"123456789"), tx, 8));
        assert!(rx
            .recv_timeout(Duration::from_secs(1))
            .unwrap()
            .unwrap_err()
            .contains("MCP_STDIO_LINE_LIMIT"));
        worker.join().unwrap();
    }
}
