use std::fs;
use std::path::PathBuf;

use snw_bots::{Level, ParamError, Role, catalog};

fn document(name: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../supply-net-war").join(name);
    fs::read_to_string(&path).unwrap_or_else(|error| panic!("读不到 {}：{error}", path.display()))
}

fn section<'a>(text: &'a str, heading: &str) -> &'a str {
    let start = text.find(heading).unwrap_or_else(|| panic!("规格里没有“{heading}”"));
    let rest = &text[start + heading.len()..];
    &rest[..rest.find("\n## ").unwrap_or(rest.len())]
}

fn table_row(section: &str, key: &str) -> Vec<String> {
    let prefix = format!("| {key} |");
    let line =
        section.lines().find(|line| line.starts_with(&prefix)).unwrap_or_else(|| panic!("第 4 节的表里没有 {key}"));
    line.trim().trim_matches('|').split('|').map(|cell| cell.trim().to_owned()).collect()
}

fn bullet<'a>(section: &'a str, title: &str) -> &'a str {
    let prefix = format!("- **{title}：** ");
    section
        .lines()
        .find_map(|line| line.strip_prefix(&prefix))
        .unwrap_or_else(|| panic!("第 4 节没有{title}的行为要点"))
}

#[test]
fn every_ladder_bot_describes_itself_like_section_4_of_the_bot_spec() {
    let text = document("BOTS.md");
    let tiers = section(&text, "## 4. 陪练梯队");
    for entry in catalog() {
        let info = entry.info;
        let Role::Ladder { tier } = info.role else {
            continue;
        };
        let expected = [
            format!("`{}`", info.name),
            info.title.to_owned(),
            tier.to_string(),
            info.style.to_owned(),
            info.purpose.to_owned(),
        ];
        assert_eq!(table_row(tiers, &format!("`{}`", info.name)), expected);
        assert_eq!(bullet(tiers, info.title), info.behavior, "{}", info.name);
        if let Some(weakness) = info.behavior.split("弱点是").nth(1) {
            assert!(info.weakness.starts_with(weakness.trim_end_matches('。')), "{} 的弱点和行为要点不一致", info.name);
        }
        let simple_only = tier == 2;
        assert_eq!(
            entry.levels == [Level::Simple],
            simple_only,
            "{}：难度 2 换成简化内核（《陪练脚本规格》第 6 节）",
            info.name
        );
    }
}

#[test]
fn every_benchmark_matches_the_style_table_of_the_tuning_standard() {
    let text = document("TUNING.md");
    let styles = section(&text, "## 4. 用什么来测：流派基准组");
    let mut codes = Vec::new();
    for entry in catalog() {
        let info = entry.info;
        let Role::Benchmark { code, constraint } = info.role else {
            continue;
        };
        codes.push(code);
        let expected = [code.to_owned(), info.title.to_owned(), info.style.to_owned(), constraint.to_owned()];
        assert_eq!(table_row(styles, code), expected);
        let index = code.trim_start_matches('B');
        assert!(info.name.starts_with(&format!("b{index}_")), "{} 的名字要以 b{index}_ 开头", info.name);
        assert!((6..=16).contains(&info.params.len()), "{} 要公开 6 到 16 个参数", info.name);
        assert_eq!(
            entry.levels,
            [Level::Full, Level::Simple],
            "{}：基准脚本默认用完整内核，S2 还要简化内核",
            info.name
        );
        let bot = entry.create(&[]).expect("默认参数");
        let mut rules: Vec<&str> = bot.conduct().iter().map(|conduct| conduct.rule).collect();
        let mut written: Vec<&str> = constraint.split('；').collect();
        rules.sort_unstable();
        written.sort_unstable();
        assert_eq!(rules, written, "{} 在对局结束时报告的行为约束要和表里一致", info.name);
    }
    assert_eq!(codes, ["B0", "B1", "B3", "B5"], "《数值调优标准》第 8 节第 2 步先做这四个");
}

#[test]
fn the_info_lists_every_parameter_with_its_range_weakness_and_counter() {
    for entry in catalog() {
        let info = entry.info;
        let text = entry.info_text();
        for spec in info.params {
            let line =
                format!("  {}：默认 {}，取值 {} 到 {}。{}", spec.name, spec.default, spec.min, spec.max, spec.help);
            assert!(text.contains(&line), "{} 的说明缺少：{line}", info.name);
            assert!((spec.min..=spec.max).contains(&spec.default), "{} 的 {} 默认值不在范围内", info.name, spec.name);
        }
        assert!(text.contains(info.weakness) && text.contains(info.counter), "{}", info.name);
    }
}

#[test]
fn bots_accept_every_parameter_inside_its_range_and_refuse_the_rest() {
    for entry in catalog() {
        let name = entry.info.name;
        assert!(entry.create(&[]).is_ok(), "{name} 的默认参数");
        assert!(matches!(entry.create(&[("no_such_param".into(), 1)]), Err(ParamError::Unknown(_))), "{name}");
        for spec in entry.info.params {
            for value in [spec.min, spec.default, spec.max] {
                assert!(entry.create(&[(spec.name.into(), value)]).is_ok(), "{name} 应当接受 {}={value}", spec.name);
            }
            for value in [spec.min.checked_sub(1), spec.max.checked_add(1)].into_iter().flatten() {
                let refused = matches!(entry.create(&[(spec.name.into(), value)]), Err(ParamError::OutOfRange { .. }));
                assert!(refused, "{name} 应当拒绝 {}={value}", spec.name);
            }
        }
    }
}
