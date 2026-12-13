//! RFC 8484 的有界 DNS wire 编解码；只从经过问题/CNAME 归属校验的 Answer 取地址。

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

const MAX_BODY: usize = 65_535;
const MAX_RECORDS: usize = 256;
const MAX_CHAIN: usize = 32;

fn host_name(host: &str) -> Option<Vec<u8>> {
    let host = host.strip_suffix('.').unwrap_or(host);
    if host.len() > 253 {
        return None;
    }
    let mut name = Vec::new();
    for label in host.split('.') {
        if label.is_empty()
            || label.len() > 63
            || !label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return None;
        }
        name.push(label.len() as u8);
        name.extend(label.bytes().map(|b| b.to_ascii_lowercase()));
    }
    name.push(0);
    (name.len() <= 255).then_some(name)
}

pub(super) fn question(host: &str, qtype: u16) -> Option<Vec<u8>> {
    if !matches!(qtype, 1 | 28) {
        return None;
    }
    // HTTP 已负责对应请求/响应；RFC 8484 GET 使用零 ID 以便缓存复用。
    let mut body = vec![0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
    body.extend(host_name(host)?);
    body.extend(qtype.to_be_bytes());
    body.extend(1_u16.to_be_bytes());
    Some(body)
}

fn word(body: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(
        body.get(at..at.checked_add(2)?)?.try_into().ok()?,
    ))
}

/// `end` 限制名称在原字段中的消耗；压缩指针只能向前文跳转，跳转也有独立上限。
fn name(body: &[u8], cursor: &mut usize, end: usize) -> Option<Vec<u8>> {
    let mut at = *cursor;
    let mut limit = end;
    let mut jumped = false;
    let mut jumps = 0;
    let mut result = Vec::new();
    loop {
        let size = *body.get(at).filter(|_| at < limit)?;
        if size & 0xc0 == 0xc0 {
            let next = at.checked_add(2)?;
            if next > limit || jumps == MAX_CHAIN {
                return None;
            }
            let target = usize::from(word(body, at)? & 0x3fff);
            if target < 12 || target >= at {
                return None;
            }
            if !jumped {
                *cursor = next;
            }
            at = target;
            limit = body.len();
            jumped = true;
            jumps += 1;
            continue;
        }
        if size & 0xc0 != 0 {
            return None;
        }
        let next = at.checked_add(1 + usize::from(size))?;
        if next > limit || result.len() + 1 + usize::from(size) > 255 {
            return None;
        }
        result.push(size);
        result.extend(body.get(at + 1..next)?.iter().map(u8::to_ascii_lowercase));
        if !jumped {
            *cursor = next;
        }
        if size == 0 {
            return Some(result);
        }
        at = next;
    }
}

enum Data {
    Address(IpAddr),
    Cname(Vec<u8>),
}

struct Answer {
    owner: Vec<u8>,
    data: Data,
}

fn record(body: &[u8], cursor: &mut usize, opt_seen: &mut bool) -> Option<Option<Answer>> {
    let owner = name(body, cursor, body.len())?;
    let rrtype = word(body, *cursor)?;
    let class = word(body, *cursor + 2)?;
    let length = usize::from(word(body, *cursor + 8)?);
    let start = cursor.checked_add(10)?;
    let end = start.checked_add(length)?;
    let bytes = body.get(start..end)?;
    let data = match rrtype {
        1 if class == 1 && length == 4 => Some(Data::Address(IpAddr::V4(Ipv4Addr::from(
            <[u8; 4]>::try_from(bytes).ok()?,
        )))),
        28 if class == 1 && length == 16 => Some(Data::Address(IpAddr::V6(Ipv6Addr::from(
            <[u8; 16]>::try_from(bytes).ok()?,
        )))),
        5 if class == 1 => {
            let mut position = start;
            let target = name(body, &mut position, end)?;
            if position != end {
                return None;
            }
            Some(Data::Cname(target))
        }
        1 | 5 | 28 => return None,
        41 => {
            // EDNS 的扩展 RCODE 和版本也必须为零，不能把扩展错误误认作 NODATA。
            if *opt_seen
                || owner != [0]
                || body.get(*cursor + 4..*cursor + 6)? != [0, 0]
                || word(body, *cursor + 6)? & 0x7fff != 0
            {
                return None;
            }
            *opt_seen = true;
            let mut option = start;
            while option < end {
                if end - option < 4 {
                    return None;
                }
                option = option.checked_add(4 + usize::from(word(body, option + 2)?))?;
                if option > end {
                    return None;
                }
            }
            None
        }
        _ => None,
    };
    *cursor = end;
    Some(data.map(|data| Answer { owner, data }))
}

pub(super) fn addresses(body: &[u8], host: &str, qtype: u16) -> Option<Vec<IpAddr>> {
    if !(12..=MAX_BODY).contains(&body.len()) || !matches!(qtype, 1 | 28) {
        return None;
    }
    // QR=1，Opcode/TC/保留 Z/RCODE=0；AA/RA/AD/CD 不影响归属与地址安全校验。
    if word(body, 0)? != 0 || word(body, 2)? & 0xfa4f != 0x8000 || word(body, 4)? != 1 {
        return None;
    }
    let answer_count = usize::from(word(body, 6)?);
    let authority_end = answer_count + usize::from(word(body, 8)?);
    let count = authority_end + usize::from(word(body, 10)?);
    if count > MAX_RECORDS {
        return None;
    }
    let expected = host_name(host)?;
    let mut cursor = 12;
    if name(body, &mut cursor, body.len())? != expected
        || word(body, cursor)? != qtype
        || word(body, cursor + 2)? != 1
    {
        return None;
    }
    cursor += 4;
    let mut answers = Vec::new();
    let mut opt_seen = false;
    for index in 0..count {
        let had_opt = opt_seen;
        if let Some(answer) = record(body, &mut cursor, &mut opt_seen)? {
            if index < answer_count {
                answers.push(answer);
            }
        }
        if !had_opt && opt_seen && index < authority_end {
            return None;
        }
    }
    if cursor != body.len() {
        return None;
    }
    chain_addresses(&answers, expected, qtype)
}

fn chain_addresses(answers: &[Answer], mut current: Vec<u8>, qtype: u16) -> Option<Vec<IpAddr>> {
    let mut visited = Vec::new();
    loop {
        if visited.len() == MAX_CHAIN || visited.contains(&current) {
            return None;
        }
        visited.push(current.clone());
        let mut cname = None;
        let mut address_seen = false;
        let mut result = Vec::new();
        for answer in answers.iter().filter(|answer| answer.owner == current) {
            match &answer.data {
                Data::Cname(target) => {
                    if cname.is_some_and(|previous| previous != target) {
                        return None;
                    }
                    cname = Some(target);
                }
                Data::Address(ip) => {
                    address_seen = true;
                    if !super::doh_config::public_unicast(*ip) {
                        return None;
                    }
                    if matches!((qtype, ip), (1, IpAddr::V4(_)) | (28, IpAddr::V6(_)))
                        && !result.contains(ip)
                    {
                        result.push(*ip);
                    }
                }
            }
        }
        match cname {
            Some(_) if address_seen => return None,
            Some(target) => current = target.clone(),
            None => return Some(result),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn response(qtype: u16, answers: u16, additional: u16) -> Vec<u8> {
        let mut body = question("www.example.com", qtype).unwrap();
        body[2..4].copy_from_slice(&0x8180_u16.to_be_bytes());
        body[6..8].copy_from_slice(&answers.to_be_bytes());
        body[10..12].copy_from_slice(&additional.to_be_bytes());
        body
    }

    fn rr(body: &mut Vec<u8>, owner: &[u8], kind: u16, data: &[u8]) {
        body.extend(owner);
        body.extend(kind.to_be_bytes());
        body.extend([0, 1, 0, 0, 0, 60]);
        body.extend((data.len() as u16).to_be_bytes());
        body.extend(data);
    }

    #[test]
    fn zero_id_question_and_host_limits() {
        let body = question("WWW.Example.COM.", 1).unwrap();
        assert_eq!(&body[..12], &[0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
        assert_eq!(&body[12..], b"\x03www\x07example\x03com\0\0\x01\0\x01");
        for host in ["", "a..com", "a.com..", "a/b", "中文.com"] {
            assert!(question(host, 1).is_none());
        }
        assert!(question(&format!("{}.com", "a".repeat(64)), 1).is_none());
        assert!(question(&vec!["a".repeat(63); 4].join("."), 1).is_none());
        assert!(question("example.com", 255).is_none());
    }

    #[test]
    fn compressed_a_and_aaaa_answers() {
        for (kind, ip) in [(1, "1.1.1.1"), (28, "2606:4700:4700::1111")] {
            let ip: IpAddr = ip.parse().unwrap();
            let bytes = match ip {
                IpAddr::V4(v) => v.octets().to_vec(),
                IpAddr::V6(v) => v.octets().to_vec(),
            };
            let mut body = response(kind, 2, 0);
            rr(&mut body, &[0xc0, 12], kind, &bytes);
            rr(&mut body, &[0xc0, 12], kind, &bytes);
            assert_eq!(addresses(&body, "WWW.EXAMPLE.COM.", kind), Some(vec![ip]));
        }
    }

    #[test]
    fn cname_chain_accepts_out_of_order_records_and_nodata() {
        let alias = b"\x05alias\xc0\x10";
        let mut body = response(1, 2, 0);
        rr(&mut body, alias, 1, &[8, 8, 8, 8]);
        rr(&mut body, &[0xc0, 12], 5, alias);
        assert_eq!(
            addresses(&body, "www.example.com", 1),
            Some(vec!["8.8.8.8".parse().unwrap()])
        );
        let mut empty = response(28, 1, 0);
        rr(&mut empty, &[0xc0, 12], 5, alias);
        assert_eq!(addresses(&empty, "www.example.com", 28), Some(vec![]));
        assert_eq!(
            addresses(&response(1, 0, 0), "www.example.com", 1),
            Some(vec![])
        );
    }

    #[test]
    fn unrelated_answers_and_additional_glue_are_not_addresses() {
        let mut body = response(1, 1, 1);
        rr(&mut body, b"\x05other\xc0\x10", 1, &[8, 8, 8, 8]);
        rr(&mut body, &[0xc0, 12], 1, &[127, 0, 0, 1]);
        assert_eq!(addresses(&body, "www.example.com", 1), Some(vec![]));
    }

    #[test]
    fn mixed_private_addresses_and_cname_conflicts_fail_closed() {
        for (kind, bytes) in [(1, vec![127, 0, 0, 1]), (28, vec![0; 16])] {
            let mut body = response(1, 2, 0);
            rr(&mut body, &[0xc0, 12], 1, &[8, 8, 8, 8]);
            rr(&mut body, &[0xc0, 12], kind, &bytes);
            assert!(addresses(&body, "www.example.com", 1).is_none());
        }
        let mut body = response(1, 2, 0);
        rr(&mut body, &[0xc0, 12], 5, b"\x05alias\xc0\x10");
        rr(&mut body, &[0xc0, 12], 5, b"\x05other\xc0\x10");
        assert!(addresses(&body, "www.example.com", 1).is_none());
        let mut cycle = response(1, 2, 0);
        rr(&mut cycle, &[0xc0, 12], 5, b"\x05alias\xc0\x10");
        rr(&mut cycle, b"\x05alias\xc0\x10", 5, &[0xc0, 12]);
        assert!(addresses(&cycle, "www.example.com", 1).is_none());
    }

    #[test]
    fn malformed_headers_names_lengths_and_questions_are_rejected() {
        let mut good = response(1, 1, 0);
        rr(&mut good, &[0xc0, 12], 1, &[8, 8, 8, 8]);
        for (offset, value) in [
            (0, 1),
            (2, 1),
            (2, 0x83),
            (3, 0x81),
            (3, 0xc0),
            (5, 2),
            (29, 28),
            (31, 2),
        ] {
            let mut body = good.clone();
            body[offset] = value;
            assert!(
                addresses(&body, "www.example.com", 1).is_none(),
                "offset {offset}"
            );
        }
        for length in 0..good.len() {
            assert!(addresses(&good[..length], "www.example.com", 1).is_none());
        }
        for owner in [&[0xc0, 33][..], &[0xc0, 0][..], &[0x40, 0][..], &[0xc0][..]] {
            let mut body = response(1, 1, 0);
            rr(&mut body, owner, 1, &[8, 8, 8, 8]);
            assert!(addresses(&body, "www.example.com", 1).is_none());
        }
        let mut trailing = good;
        trailing.push(0);
        assert!(addresses(&trailing, "www.example.com", 1).is_none());
        assert!(addresses(&vec![0; MAX_BODY + 1], "www.example.com", 1).is_none());
    }

    #[test]
    fn edns_errors_misplaced_opt_and_excessive_counts_are_rejected() {
        let opt = [0, 0, 41, 4, 208, 0, 0, 0, 0, 0, 0];
        let mut good = response(1, 0, 1);
        good.extend(opt);
        assert_eq!(addresses(&good, "www.example.com", 1), Some(vec![]));
        for offset in [38, 39, 40, 43] {
            let mut body = good.clone();
            body[offset] = 1;
            assert!(addresses(&body, "www.example.com", 1).is_none());
        }
        for (answers, additional) in [(1, 0), (0, 2), (257, 0)] {
            let mut body = response(1, answers, additional);
            body.extend(opt);
            assert!(addresses(&body, "www.example.com", 1).is_none());
        }
    }
}
