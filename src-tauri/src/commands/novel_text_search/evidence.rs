use super::{source::Source, tokens, SearchHit};

pub(super) struct Evidence {
    pub start: usize,
    end: usize,
    quote: String,
}

pub(super) fn find(content: &str, query: &str) -> (Vec<Evidence>, bool) {
    let (_, _, word) = tokens::route(query);
    let query_len = query.chars().count();
    let mut scan_byte = 0;
    let mut scan_scalar = 0;
    let mut matches = Vec::new();
    while let Some(relative) = content[scan_byte..].find(query) {
        let start = scan_byte + relative;
        let end = start + query.len();
        let scalar = scan_scalar + content[scan_byte..start].chars().count();
        if !word || tokens::word_boundary(content, start, end) {
            if matches.len() == 200 {
                return (matches, true);
            }
            let mut before: Vec<_> = content[..start].chars().rev().take(42).collect();
            before.reverse();
            let mut quote: String = before.into_iter().collect();
            quote.push_str(query);
            quote.extend(content[end..].chars().take(42));
            matches.push(Evidence {
                start: scalar,
                end: scalar + query_len,
                quote,
            });
        }
        // Advance one scalar so overlapping literal occurrences remain visible.
        scan_byte = start + content[start..].chars().next().unwrap().len_utf8();
        scan_scalar = scalar + 1;
    }
    (matches, false)
}

pub(super) fn hit(source: &Source, hash: &str, query: &str, evidence: Evidence) -> SearchHit {
    SearchHit {
        kind: source.kind.clone(),
        id: source.id.clone(),
        title: source.title.clone(),
        quote: evidence.quote,
        match_text: query.into(),
        start_scalar: evidence.start,
        end_scalar: evidence.end,
        content_hash: hash.into(),
        chapter_id: (source.kind == "chapter").then(|| source.id.clone()),
        volume_id: source.volume_id.clone(),
        volume_title: source.volume_title.clone(),
        note_id: (source.kind == "note").then(|| source.id.clone()),
        document_id: (source.kind == "document").then(|| source.id.clone()),
        link_id: source.link_id.clone(),
        source_path: source.source_path.clone(),
        source_root_name: source.source_root_name.clone(),
        source_root_id: source.source_root_id.clone(),
    }
}
