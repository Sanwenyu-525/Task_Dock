use super::*;

#[test]
fn timezone_switch_keeps_old_dates_and_affects_new_records_and_today() {
    let (db, project, chapter) = fixture();
    configure(&db, &project, true, "+14:00");
    record_at(&db, &project, &chapter, "2026-12-07T10:30:00Z", 0, 2);
    configure(&db, &project, true, "-12:00");
    record_at(&db, &project, &chapter, "2026-12-07T10:30:00Z", 2, 1);
    let data = db
        .with_read(|conn| {
            store::get_at_in_conn(
                conn,
                &project,
                Some("2026-12"),
                instant("2026-12-07T10:30:00Z"),
            )
        })
        .unwrap();
    assert_eq!(data.today, "2026-12-06");
    assert_eq!(data.streak, 1); // 旧时区的“明天”不改写，也不混进当前连写链。
    assert_eq!(
        data.days,
        vec![
            WritingActivityDay {
                date: "2026-12-06".into(),
                net_words: -1,
                save_count: 1
            },
            WritingActivityDay {
                date: "2026-12-08".into(),
                net_words: 2,
                save_count: 1
            },
        ]
    );
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT timezone,utc_offset_seconds FROM novel_writing_activity_events ORDER BY id",
        )?;
        let stamps = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        assert_eq!(
            stamps,
            vec![("+14:00".into(), 50400), ("-12:00".into(), -43200)]
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn streak_starts_today_or_yesterday_counts_zero_or_negative_and_stops_at_a_gap() {
    let (db, project, chapter) = fixture();
    configure(&db, &project, true, "+00:00");
    for (day, before, after) in [(4, 0, 1), (6, 2, 1), (7, 1, 1)] {
        record_at(
            &db,
            &project,
            &chapter,
            &format!("2026-12-{day:02}T12:00:00Z"),
            before,
            after,
        );
    }
    for (today, expected) in [(7, 2), (8, 2), (9, 0)] {
        let data = db
            .with_read(|conn| {
                store::get_at_in_conn(
                    conn,
                    &project,
                    Some("2025-01"),
                    instant(&format!("2026-12-{today:02}T13:00:00Z")),
                )
            })
            .unwrap();
        assert_eq!(data.streak, expected);
        assert!(data.days.is_empty()); // 所选历史月份不改变当前连写统计。
    }
}

#[test]
fn timezone_and_calendar_validation_includes_utc_leap_days_and_month_boundaries() {
    assert_eq!(time::normalize_timezone("-00:00").unwrap(), "+00:00");
    for invalid in [
        "UTC",
        "Asia/Shanghai",
        "+24:00",
        "+08:60",
        "+8:00",
        "+08:00x",
    ] {
        assert!(time::normalize_timezone(invalid).is_err(), "{invalid}");
    }
    assert_eq!(time::month_bounds("2024-02").unwrap().1, "2024-02-29");
    assert_eq!(time::month_bounds("2026-12").unwrap().1, "2026-12-31");
    for invalid in ["2026-00", "2026-13", "2026-2", "2026-12-01"] {
        assert!(time::month_bounds(invalid).is_err());
    }
    for invalid in ["2026-02-29", "2026-12-32", "2026-2-01", "0000-01-01"] {
        assert!(time::validate_date(invalid).is_err());
    }
}

#[test]
fn system_timezone_resolves_each_instant_instead_of_caching_an_offset() {
    use chrono::Local;
    for value in ["2026-01-07T23:30:00Z", "2026-07-07T23:30:00Z"] {
        let utc = instant(value);
        let expected = utc.with_timezone(&Local).fixed_offset();
        let (date, offset) = time::local_stamp("system", utc).unwrap();
        assert_eq!(date, expected.date_naive());
        assert_eq!(offset, expected.offset().local_minus_utc());
    }
}
