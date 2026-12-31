use crate::model::{
    fields_of, tables, type_kind, type_sources, Data, Field, PathKey, Problem, Snapshot, Source,
    PRIMITIVES,
};
use crate::schema::profile_with_indices;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

/// シリアライズ番号（MessagePack の `[Key]`）の上限。
pub const MAX_FIELD_KEY: i64 = 65535;

pub fn int_range(primitive: &str) -> Option<(i128, i128)> {
    match primitive {
        "int" => Some((-2147483648, 2147483647)),
        "uint" => Some((0, 4294967295)),
        "long" => Some((-9223372036854775808, 9223372036854775807)),
        "ulong" => Some((0, 18446744073709551615)),
        _ => None,
    }
}

fn fingerprint_json(value: &Data) -> Value {
    match value {
        Data::Null | Data::Undefined => Value::Null,
        Data::Bool(b) => Value::Bool(*b),
        Data::Int(n) => json!({ "$integer": n.to_string() }),
        Data::Float(f) => {
            if f.is_finite() && f.fract() == 0.0 && f.abs() <= 9007199254740991.0 {
                json!({ "$integer": (*f as i128).to_string() })
            } else {
                serde_json::Number::from_f64(*f)
                    .map(Value::Number)
                    .unwrap_or(Value::Null)
            }
        }
        Data::Str(s) => Value::String(s.clone()),
        Data::Array(arr) => Value::Array(arr.iter().map(fingerprint_json).collect()),
        Data::Map(map) => {
            let mut obj = serde_json::Map::new();
            for (k, v) in map {
                obj.insert(k.clone(), fingerprint_json(v));
            }
            Value::Object(obj)
        }
    }
}

pub fn fingerprint(value: &Data) -> String {
    serde_json::to_string(&fingerprint_json(value)).unwrap_or_default()
}

pub fn valid_identifier(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == '_') {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_') && namespace_segment(name)
}

pub fn namespace_segment(name: &str) -> bool {
    static IDENT: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    const RESERVED: &str = "abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while __arglist __makeref __reftype __refvalue";
    IDENT
        .get_or_init(|| {
            regex::Regex::new(r"\A[_\p{L}\p{Nl}][_\p{L}\p{Nl}\p{Nd}\p{Mn}\p{Mc}\p{Pc}]*\z").unwrap()
        })
        .is_match(name)
        && !RESERVED.split_ascii_whitespace().any(|word| word == name)
}

pub fn public_name(name: &str) -> String {
    let mut out = String::new();
    let mut cap_next = true;
    for c in name.chars() {
        if matches!(c, '-' | '_' | ' ') {
            cap_next = true;
        } else if cap_next && c.is_ascii_alphabetic() {
            out.push(c.to_ascii_uppercase());
            cap_next = false;
        } else {
            out.push(c);
            cap_next = false;
        }
    }
    out
}

fn generated_type(source: &Source) -> String {
    let data = &source.data;
    if data.get("kind").and_then(Data::as_str) == Some("type") {
        return data
            .get("name")
            .and_then(Data::as_str)
            .unwrap_or("")
            .to_string();
    }
    data.get("csharpName")
        .and_then(Data::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| public_name(data.get("table").and_then(Data::as_str).unwrap_or("")))
}

type Types<'a> = HashMap<&'a str, &'a Source>;

fn primitive<'a>(types: &'a Types, field: &'a Field) -> &'a str {
    types
        .get(field.r#type.as_str())
        .and_then(|t| t.data.get("valueObject"))
        .and_then(|v| v.get("underlying"))
        .and_then(Data::as_str)
        .unwrap_or(&field.r#type)
}

pub fn validate(input: &Snapshot, profile: &str) -> Vec<Problem> {
    if profile.is_empty() {
        return validate_resolved(input).1;
    }
    let (filtered, indices) = profile_with_indices(input, profile);
    let (_, mut problems) = validate_resolved(&filtered);
    for problem in &mut problems {
        if let [PathKey::Key(key), PathKey::Index(i), ..] = problem.path.as_mut_slice() {
            if key == "records" {
                if let Some(original) = indices.get(&problem.source).and_then(|rows| rows.get(*i)) {
                    *i = *original;
                }
            }
        }
    }
    problems
}

pub(crate) fn validate_resolved(input: &Snapshot) -> (Snapshot, Vec<Problem>) {
    let (snapshot, mut problems) = crate::master_values::resolve(input);
    let masters: HashSet<_> = input
        .sources
        .iter()
        .filter(|s| crate::master_values::is_master(s))
        .map(|s| &s.id)
        .collect();
    let mut add = |source: &Source, path: Vec<PathKey>, message: String, code: &str| {
        if problems.len() < 2000 {
            problems.push(Problem {
                source: source.id.clone(),
                path,
                message,
                code: code.to_string(),
            });
        }
    };

    let all_tables = tables(&snapshot);
    let all_types = type_sources(&snapshot);
    let types: Types = all_types
        .iter()
        .filter_map(|s| Some((s.data.get("name")?.as_str()?, s)))
        .collect();
    let mut names = HashSet::new();
    let mut generated: HashMap<String, &Source> = HashMap::new();
    let mut namespace_segments: HashSet<String> = HashSet::new();
    if let Some(ns) = &snapshot.config.namespaces {
        for source in &snapshot.sources {
            if source.syntax_error.is_some() || !source.data.is_object() {
                continue;
            }
            let kind = source
                .data
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if !matches!(kind, "schema" | "type") {
                continue;
            }
            let full = ns.for_source(&source.path);
            if let Some(rest) = full.strip_prefix(&format!("{}.", ns.root)) {
                for seg in rest.split('.') {
                    namespace_segments.insert(seg.to_string());
                }
            }
        }
    }

    for source in &snapshot.sources {
        if let Some(err) = &source.syntax_error {
            add(source, vec![], err.clone(), "YAML");
            continue;
        }
        if !source.data.is_object() {
            add(
                source,
                vec![],
                "定義は項目と値を持つ形式にしてください。".to_string(),
                "SHAPE",
            );
            continue;
        }
        let kind = source
            .data
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if matches!(kind, "schema" | "type") {
            if let Some(ns) = &snapshot.config.namespaces {
                if let Err(message) = ns.check_source(&source.path) {
                    add(source, vec![], message, "NAMESPACE");
                }
            }
        }
        if !matches!(kind, "schema" | "data" | "type") {
            add(
                source,
                vec![PathKey::from("kind")],
                "種類はschema / data / typeを指定してください。".to_string(),
                "KIND",
            );
        }
        if kind == "data" {
            let tbl = source.data.get("table").map(|v| v.text()).unwrap_or_default();
            if !all_tables.iter().any(|t| t.name == tbl) {
                add(
                    source,
                    vec![PathKey::from("table")],
                    format!("表「{tbl}」が見つかりません。"),
                    "TABLE",
                );
            }
        }
        let decl_name_opt = if kind == "schema" {
            Some(source.data.get("table"))
        } else if kind == "type" {
            Some(source.data.get("name"))
        } else {
            None
        };
        if let Some(decl_val) = decl_name_opt {
            let name_str = decl_val.and_then(|v| v.as_str()).unwrap_or("");
            if name_str.is_empty() {
                add(source, vec![], "名前を入力してください。".to_string(), "NAME");
            } else if names.contains(&format!("{kind}:{name_str}")) {
                add(
                    source,
                    vec![],
                    format!("名前「{name_str}」が重複しています。"),
                    "NAME",
                );
            }
            let key_str = decl_val.map(|v| v.text()).unwrap_or_default();
            names.insert(format!("{kind}:{key_str}"));
            let generated_name = generated_type(source);
            let folded = generated_name.to_ascii_lowercase();
            if matches!(
                folded.as_str(),
                "memorydatabase"
                    | "databasebuilder"
                    // MasterMemory 4 が、ルートの名前空間に作るクラス。同じ名前の型があると、Build がコンパイルできない。
                    // 経緯: move-to-mastermemory-v4 / テスト: Rust の検証はシリアライズ番号の上限と予約した生成名を確かめる
                    | "mastermemorytableformatters"
                    | "mastervaluedatabase"
                    | "memorydatabasemastervalueextensions"
                    | "mastermemory.options"
            ) {
                add(
                    source,
                    vec![],
                    format!(
                        "{} の生成名「{generated_name}」は予約されています。",
                        source.path
                    ),
                    "NAME",
                );
            }
            if let Some(other) = generated.get(&folded) {
                let message = format!("生成するC#名またはファイル名「{generated_name}.g.cs」が重複しています（{}、{}）。", other.path, source.path);
                add(other, vec![], message.clone(), "NAME");
                add(source, vec![], message, "NAME");
            } else {
                generated.insert(folded, source);
            }
            if kind == "schema"
                && source
                    .data
                    .get("csharpName")
                    .is_some_and(|v| !matches!(v, Data::Null | Data::Str(_) | Data::Undefined))
            {
                add(
                    source,
                    vec!["csharpName".into()],
                    "C#名には文字列を指定してください。".into(),
                    "NAME",
                );
            }
            if !valid_identifier(&generated_name) {
                add(
                    source,
                    vec![],
                    "生成する型名は英字・数字・_で指定してください。".to_string(),
                    "NAME",
                );
            } else if namespace_segments.contains(&generated_name) {
                add(
                    source,
                    vec![],
                    format!(
                        "型名「{generated_name}」が名前空間のフォルダ名と重複しています。C#の型名またはフォルダ名を変更するか、フォルダの名前空間反映をOFFにしてください。"
                    ),
                    "NAMESPACE",
                );
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn check_field_value(
        types: &Types,
        source: &Source,
        path: Vec<PathKey>,
        field: &Field,
        value: Option<&Data>,
        seen: &HashSet<String>,
        add: &mut dyn FnMut(&Source, Vec<PathKey>, String, &str),
    ) {
        let Some(val) = value else {
            add(
                source,
                path,
                "値がありません。入力するか初期値を作成してください。".to_string(),
                "VALUE",
            );
            return;
        };
        if matches!(val, Data::Undefined) {
            add(
                source,
                path,
                "値がありません。入力するか初期値を作成してください。".to_string(),
                "VALUE",
            );
            return;
        }
        if matches!(val, Data::Null) {
            if !field.nullable {
                add(
                    source,
                    path,
                    "値が必要です。「値を作成」から初期値を用意できます。".to_string(),
                    "VALUE",
                );
            }
            return;
        }
        if field.array {
            let Some(arr) = val.as_array() else {
                add(
                    source,
                    path,
                    "配列の値が必要です。配列を開いて修復してください。".to_string(),
                    "VALUE",
                );
                return;
            };
            let mut elem_field = field.clone();
            elem_field.array = false;
            elem_field.nullable = false;
            for (i, item) in arr.iter().enumerate() {
                let mut sub_path = path.clone();
                sub_path.push(PathKey::from(i));
                check_field_value(types, source, sub_path, &elem_field, Some(item), seen, add);
            }
            return;
        }

        let t_src = types.get(field.r#type.as_str()).copied();
        let kind = type_kind(t_src);
        let primitive = primitive(types, field);

        if primitive == "string" {
            if val.as_str().is_none() {
                add(
                    source,
                    path,
                    "文字列を入力してください。".to_string(),
                    "VALUE",
                );
            }
            return;
        }
        if primitive == "bool" {
            if val.as_bool().is_none() {
                add(
                    source,
                    path,
                    "真偽値を選択してください。".to_string(),
                    "VALUE",
                );
            }
            return;
        }
        if let Some((min, max)) = int_range(primitive) {
            let ok = val
                .as_i128()
                .map(|n| n >= min && n <= max)
                .unwrap_or(false);
            if !ok {
                add(
                    source,
                    path,
                    format!("{primitive}の整数（{min} ～ {max}）を入力してください。"),
                    "VALUE",
                );
            }
            return;
        }
        if primitive == "float" || primitive == "double" {
            let ok = val
                .as_f64()
                .map(|f| {
                    f.is_finite()
                        && (primitive != "float" || f.abs() <= 3.4028234663852886e38)
                })
                .unwrap_or(false);
            if !ok {
                add(
                    source,
                    path,
                    "範囲内の有限な数値を入力してください。".to_string(),
                    "VALUE",
                );
            }
            return;
        }
        if kind == Some("enum") {
            let t = t_src.as_ref().unwrap();
            let members = t
                .data
                .get("enum")
                .and_then(|e| e.get("members"))
                .and_then(|m| m.as_array())
                .cloned()
                .unwrap_or_default();
            let ok = val
                .as_str()
                .map(|s| {
                    members
                        .iter()
                        .any(|m| m.get("name").and_then(|v| v.as_str()) == Some(s))
                })
                .unwrap_or(false);
            if !ok {
                add(
                    source,
                    path,
                    "定義されたEnumの候補を選択してください。".to_string(),
                    "VALUE",
                );
            }
            return;
        }
        if kind == Some("flags") {
            let t = t_src.as_ref().unwrap();
            let member_names: Vec<String> = t
                .data
                .get("flags")
                .and_then(|e| e.get("members"))
                .and_then(|m| m.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m.get("name").and_then(|v| v.as_str()).map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let ok = if let Some(arr) = val.as_array() {
                let strs: Vec<&str> = arr.iter().filter_map(|x| x.as_str()).collect();
                let unique: HashSet<&str> = strs.iter().copied().collect();
                !arr.is_empty()
                    && strs.len() == arr.len()
                    && strs.iter().all(|s| member_names.iter().any(|m| m == s))
                    && unique.len() == strs.len()
                    && !(strs.len() > 1 && strs.contains(&"None"))
            } else {
                false
            };
            if !ok {
                add(
                    source,
                    path,
                    "Flagsの候補を選択してください。「なし」は単独で選択します。".to_string(),
                    "VALUE",
                );
            }
            return;
        }
        if kind == Some("custom") {
            if !val.is_object() {
                add(
                    source,
                    path,
                    "構造体の値が必要です。開いて修復してください。".to_string(),
                    "VALUE",
                );
                return;
            }
            if seen.contains(&field.r#type) {
                add(
                    source,
                    path,
                    "型の循環があります。".to_string(),
                    "VALUE",
                );
                return;
            }
            let mut next_seen = seen.clone();
            next_seen.insert(field.r#type.clone());
            for f in fields_of(t_src.as_ref().unwrap()) {
                let mut sub_path = path.clone();
                sub_path.push(PathKey::from(f.name.clone()));
                check_field_value(
                    types,
                    source,
                    sub_path,
                    &f,
                    val.get(&f.name),
                    &next_seen,
                    add,
                );
            }
            return;
        }
        let t_label = if field.r#type.is_empty() {
            "未選択"
        } else {
            &field.r#type
        };
        add(
            source,
            path,
            format!("型「{t_label}」が見つかりません。"),
            "TYPE",
        );
    }

    for source in all_tables.iter().map(|t| &t.source).chain(&all_types) {
        let fields = fields_of(source);
        let owner = generated_type(source);
        let mut members = HashSet::from([owner.clone()]);
        let mut field_names = HashSet::new();
        let mut field_keys = HashSet::new();
        let container: Vec<PathKey> = if source.data.get("custom").is_some() {
            vec![PathKey::from("custom"), PathKey::from("fields")]
        } else {
            vec![PathKey::from("fields")]
        };

        for (i, field) in fields.iter().enumerate() {
            let mut name_path = container.clone();
            name_path.push(PathKey::from(i));
            name_path.push(PathKey::from("name"));
            if field.name.is_empty() || field_names.contains(&field.name) {
                add(
                    source,
                    name_path.clone(),
                    "項目名が空か重複しています。".to_string(),
                    "FIELD",
                );
            }
            let property = if masters.contains(&source.id) {
                field.name.clone()
            } else {
                public_name(&field.name)
            };
            if !valid_identifier(&property) || !members.insert(property.clone()) {
                add(source, name_path.clone(), format!("生成プロパティ「{property}」が不正または型名・他のメンバーと重複しています。"), "FIELD");
            }
            if !valid_identifier(&field.name) {
                add(
                    source,
                    name_path,
                    "項目名は英字・数字・_で指定してください。".to_string(),
                    "FIELD",
                );
            }
            field_names.insert(field.name.clone());

            let key = field.key.unwrap_or(i as i64);
            let mut key_path = container.clone();
            key_path.push(PathKey::from(i));
            key_path.push(PathKey::from("key"));
            // 上限は MessagePack for C# 4 の決まり。超えると、Build の途中で C# のコンパイルエラーになる。
            // 経緯: move-to-mastermemory-v4 / テスト: Rust の検証はシリアライズ番号の上限と予約した生成名を確かめる
            if !(0..=MAX_FIELD_KEY).contains(&key) || field_keys.contains(&key) {
                add(
                    source,
                    key_path,
                    "シリアライズ番号は重複しない0〜65535の整数にしてください。".to_string(),
                    "KEY",
                );
            }
            field_keys.insert(key);

            if !PRIMITIVES.contains(&field.r#type.as_str())
                && !types.contains_key(field.r#type.as_str())
            {
                let mut type_path = container.clone();
                type_path.push(PathKey::from(i));
                type_path.push(PathKey::from("type"));
                add(
                    source,
                    type_path,
                    format!("型「{}」が見つかりません。", field.r#type),
                    "TYPE",
                );
            }
        }

        if let Some(refs) = source.data.get("references").and_then(Data::as_array) {
            for (i, reference) in refs.iter().enumerate() {
                let method = reference
                    .get("csharpName")
                    .and_then(Data::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| {
                        format!(
                            "Get{}",
                            public_name(reference.get("name").and_then(Data::as_str).unwrap_or(""))
                        )
                    });
                if !members.insert(method.clone()) {
                    add(
                        source,
                        vec!["references".into(), i.into()],
                        format!("生成メソッド「{method}」が型名・他のメンバーと重複しています。"),
                        "NAME",
                    );
                }
            }
        }
        let kind = type_kind(Some(source));
        let src_kind = source.data.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        if src_kind == "type" {
            let defined_count = ["enum", "flags", "custom", "valueObject"]
                .iter()
                .filter(|k| {
                    source
                        .data
                        .get(**k)
                        .map(|v| !v.is_null_or_undefined() && v != &Data::Bool(false))
                        .unwrap_or(false)
                })
                .count();
            if defined_count != 1 {
                add(
                    source,
                    vec![],
                    "型の種類を一つ定義してください。ソースから修正できます。".to_string(),
                    "TYPE",
                );
            }
        }
        if (src_kind == "schema"
            && source.data.get("fields").and_then(|v| v.as_array()).is_none())
            || (kind == Some("custom")
                && source
                    .data
                    .get("custom")
                    .and_then(|c| c.get("fields"))
                    .and_then(|v| v.as_array())
                    .is_none())
        {
            add(
                source,
                vec![],
                "フィールドの一覧は配列にしてください。".to_string(),
                "FIELD",
            );
        }

        for k in ["secondaryKeys", "references"] {
            if let Some(val) = source.data.get(k) {
                if !matches!(val, Data::Undefined) && val.as_array().is_none() {
                    add(
                        source,
                        vec![PathKey::from(k)],
                        "キー・参照の一覧は配列にしてください。ソースから修正できます。".to_string(),
                        "SHAPE",
                    );
                }
            }
        }

        if matches!(kind, Some("enum") | Some("flags")) {
            let k_str = kind.unwrap();
            let def = source.data.get(k_str).cloned().unwrap_or(Data::Null);
            let members = def
                .get("members")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let mut m_names = HashSet::new();
            let mut m_values = HashSet::new();
            if members.is_empty() {
                add(
                    source,
                    vec![PathKey::from(k_str), PathKey::from("members")],
                    "候補を追加してください。".to_string(),
                    "ENUM",
                );
            }
            let underlying = def
                .get("underlying")
                .and_then(|v| v.as_str())
                .unwrap_or("int");
            let range = int_range(underlying);
            for (i, m) in members.iter().enumerate() {
                let m_name = m.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if !valid_identifier(m_name)
                    || m_name == owner
                    || m_name == "value__"
                    || m_names.contains(m_name)
                {
                    add(
                        source,
                        vec![
                            PathKey::from(k_str),
                            PathKey::from("members"),
                            PathKey::from(i),
                        ],
                        "候補名が空・不正・重複しています。".to_string(),
                        "ENUM",
                    );
                }
                m_names.insert(m_name.to_string());
                let val_str = m.get("value").map(|v| v.text()).unwrap_or_default();
                if m_values.contains(&val_str) {
                    add(
                        source,
                        vec![
                            PathKey::from(k_str),
                            PathKey::from("members"),
                            PathKey::from(i),
                        ],
                        "候補の数値が重複しています。".to_string(),
                        "ENUM",
                    );
                }
                m_values.insert(val_str);

                let parsed_n = m.get("value").and_then(|v| v.parse_bigint());
                if let (Some(n), Some((min, max))) = (parsed_n, range) {
                    if n < min || n > max {
                        add(
                            source,
                            vec![
                                PathKey::from(k_str),
                                PathKey::from("members"),
                                PathKey::from(i),
                            ],
                            "整数の値と基になる型を確認してください。".to_string(),
                            "ENUM",
                        );
                    } else if k_str == "flags" {
                        let width: u32 = if underlying == "long" || underlying == "ulong" {
                            64
                        } else {
                            32
                        };
                        let bits: u128 = if n < 0 {
                            ((1i128 << width) + n) as u128
                        } else {
                            n as u128
                        };
                        let bad_flag = if m_name == "None" {
                            n != 0
                        } else {
                            bits == 0 || (bits & (bits - 1)) != 0
                        };
                        if bad_flag {
                            add(
                                source,
                                vec![
                                    PathKey::from(k_str),
                                    PathKey::from("members"),
                                    PathKey::from(i),
                                ],
                                "FlagsはNone=0、その他は重複しない単一bitにしてください。"
                                    .to_string(),
                                "FLAGS",
                            );
                        }
                    }
                } else {
                    add(
                        source,
                        vec![
                            PathKey::from(k_str),
                            PathKey::from("members"),
                            PathKey::from(i),
                        ],
                        "整数の値と基になる型を確認してください。".to_string(),
                        "ENUM",
                    );
                }
            }
            if k_str == "flags" && !m_names.contains("None") {
                add(
                    source,
                    vec![PathKey::from(k_str), PathKey::from("members")],
                    "None=0を追加してください。".to_string(),
                    "FLAGS",
                );
            }
        }

        if kind == Some("valueObject") {
            if matches!(
                owner.as_str(),
                "Value" | "ToString" | "Equals" | "GetHashCode" | "CompareTo"
            ) {
                add(
                    source,
                    vec!["name".into()],
                    format!("型名「{owner}」がValueObjectの生成メンバーと重複しています。"),
                    "NAME",
                );
            }
            let u = source
                .data
                .get("valueObject")
                .and_then(|v| v.get("underlying"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if !matches!(u, "int" | "uint" | "long" | "ulong" | "string") {
                add(
                    source,
                    vec![PathKey::from("valueObject")],
                    "基になる型は整数または文字列を選んでください。".to_string(),
                    "TYPE",
                );
            }
        }
    }

    fn visit_cycle(
        types: &Types,
        name: &str,
        visiting: &mut HashSet<String>,
        cleared: &mut HashSet<String>,
        cyclic: &mut HashMap<String, String>,
    ) -> Option<String> {
        if cleared.contains(name) {
            return None;
        }
        if visiting.contains(name) {
            return Some(name.to_string());
        }
        if let Some(found) = cyclic.get(name) {
            return Some(found.clone());
        }
        let Some(src) = types.get(name) else {
            return None;
        };
        if src.data.get("custom").is_none() {
            return None;
        }
        visiting.insert(name.to_string());
        let mut cycle = None;
        for f in fields_of(src) {
            if cycle.is_none() {
                cycle = visit_cycle(types, &f.r#type, visiting, cleared, cyclic);
            }
        }
        visiting.remove(name);
        if let Some(ref found) = cycle {
            cyclic.insert(name.to_string(), found.clone());
        } else {
            cleared.insert(name.to_string());
        }
        cycle
    }

    let mut visiting = HashSet::new();
    let mut cleared = HashSet::new();
    let mut cyclic = HashMap::new();
    for s in &all_types {
        let t_name = s.data.get("name").map(|v| v.text()).unwrap_or_default();
        if let Some(cycle) = visit_cycle(&types, &t_name, &mut visiting, &mut cleared, &mut cyclic)
        {
            add(
                s,
                vec![],
                format!("型「{cycle}」の循環があります。"),
                "CYCLE",
            );
        }
    }

    for table in &all_tables {
        let mut rows: Vec<(&Source, &Data, usize)> = Vec::new();
        for source in &table.sources {
            if let Some(rec_val) = source.data.get("records") {
                if !matches!(rec_val, Data::Undefined) && rec_val.as_array().is_none() {
                    add(
                        source,
                        vec![PathKey::from("records")],
                        "レコード一覧は配列にしてください。".to_string(),
                        "RECORDS",
                    );
                    continue;
                }
            }
            let Some(rec_arr) = source.data.get("records").and_then(|v| v.as_array()) else {
                continue;
            };
            for (index, row) in rec_arr.iter().enumerate() {
                rows.push((source, row, index));
                if !row.is_object() {
                    add(
                        source,
                        vec![PathKey::from("records"), PathKey::from(index)],
                        "レコードを項目と値の形式にしてください。".to_string(),
                        "VALUE",
                    );
                    continue;
                }
                for f in &table.fields {
                    check_field_value(
                        &types,
                        source,
                        vec![
                            PathKey::from("records"),
                            PathKey::from(index),
                            PathKey::from(f.name.clone()),
                        ],
                        f,
                        row.get(&f.name),
                        &HashSet::new(),
                        &mut add,
                    );
                }
            }
        }

        let pk_val = table.source.data.get("primaryKey");
        let pk_fields_len = pk_val
            .and_then(|v| v.get("fields"))
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        if pk_fields_len == 0 {
            add(
                &table.source,
                vec![PathKey::from("primaryKey")],
                "主キーの項目を選択してください。".to_string(),
                "KEY",
            );
        }

        let mut all_keys = Vec::new();
        if let Some(pk) = pk_val.filter(|v| !v.is_null_or_undefined()) {
            all_keys.push((None, pk));
        }
        if let Some(sk_arr) = table
            .source
            .data
            .get("secondaryKeys")
            .and_then(|v| v.as_array())
        {
            all_keys.extend(sk_arr.iter().enumerate().map(|(i, sk)| (Some(i), sk)));
        }

        for (key_index, key) in all_keys {
            let key_path: Vec<PathKey> = match key_index {
                Some(i) => vec!["secondaryKeys".into(), i.into()],
                None => vec!["primaryKey".into()],
            };
            let Some(k_fields_arr) = key.get("fields").and_then(|v| v.as_array()) else {
                add(
                    &table.source,
                    key_path.clone(),
                    "キーの項目を選択してください。".to_string(),
                    "KEY",
                );
                continue;
            };
            if k_fields_arr.is_empty() {
                add(
                    &table.source,
                    key_path.clone(),
                    "キーの項目を選択してください。".to_string(),
                    "KEY",
                );
                continue;
            }
            let k_fields: Vec<String> = k_fields_arr
                .iter()
                .map(|x| x.text())
                .collect();
            let mut valid = true;
            for name in &k_fields {
                let field = table.fields.iter().find(|f| &f.name == name);
                let valid_key_field = if let Some(f) = field {
                    let base = primitive(&types, f);
                    !f.array
                        && !f.nullable
                        && (matches!(base, "int" | "uint" | "long" | "ulong" | "string")
                            || type_kind(types.get(f.r#type.as_str()).copied()) == Some("enum"))
                } else {
                    false
                };
                if !valid_key_field {
                    valid = false;
                    add(
                        &table.source,
                        key_path.clone(),
                        format!("キー「{name}」は必須の整数・文字列・ID・Enum項目にしてください。"),
                        "KEY",
                    );
                }
            }

            let non_unique = key
                .get("nonUnique")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !valid || (non_unique && key_index.is_some()) {
                continue;
            }
            let mut used = HashSet::new();
            for (source, row, index) in &rows {
                let tuple = Data::Array(
                    k_fields
                        .iter()
                        .map(|n| row.get(n).cloned().unwrap_or(Data::Undefined))
                        .collect(),
                );
                let sig = fingerprint(&tuple);
                if used.contains(&sig) {
                    add(
                        source,
                        vec![PathKey::from("records"), PathKey::from(*index)],
                        format!("キー（{}）が重複しています。", k_fields.join(", ")),
                        "DUPLICATE",
                    );
                }
                used.insert(sig);
            }
        }

        if let Some(refs) = table
            .source
            .data
            .get("references")
            .and_then(|v| v.as_array())
        {
            for (ref_index, reference) in refs.iter().enumerate() {
                let ref_name = reference
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let csharp_name = reference
                    .get("csharpName")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !valid_identifier(ref_name)
                    || (!csharp_name.is_empty() && !valid_identifier(csharp_name))
                {
                    add(
                        &table.source,
                        vec!["references".into(), ref_index.into()],
                        "参照の名前は英字・数字・_で指定してください。".to_string(),
                        "NAME",
                    );
                }
                let target_table_name = reference
                    .get("target")
                    .and_then(|t| t.get("table"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let target = all_tables.iter().find(|t| t.name == target_table_name);
                let own_fields: Option<Vec<String>> = reference
                    .get("fields")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().map(|x| x.text()).collect());
                let target_fields: Option<Vec<String>> = reference
                    .get("target")
                    .and_then(|t| t.get("fields"))
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().map(|x| x.text()).collect());

                let (Some(target_tbl), Some(own_f), Some(target_f)) =
                    (target, own_fields, target_fields)
                else {
                    add(
                        &table.source,
                        vec!["references".into(), ref_index.into()],
                        format!("参照「{ref_name}」の表と項目を設定してください。"),
                        "REFERENCE",
                    );
                    continue;
                };
                if own_f.is_empty()
                    || own_f.len() != target_f.len()
                    || own_f
                        .iter()
                        .any(|n| !table.fields.iter().any(|f| &f.name == n))
                    || target_f
                        .iter()
                        .any(|n| !target_tbl.fields.iter().any(|f| &f.name == n))
                {
                    add(
                        &table.source,
                        vec!["references".into(), ref_index.into()],
                        format!("参照「{ref_name}」の表と項目を設定してください。"),
                        "REFERENCE",
                    );
                    continue;
                }

                let own = own_f
                    .iter()
                    .filter_map(|n| table.fields.iter().find(|f| &f.name == n))
                    .collect::<Vec<_>>();
                if own.iter().any(|f| f.array || f.nullable != own[0].nullable)
                    || target_f
                        .iter()
                        .any(|n| target_tbl.fields.iter().any(|f| &f.name == n && f.array))
                {
                    add(
                        &table.source,
                        vec!["references".into(), ref_index.into()],
                        "配列は参照キーにできません。複合参照のnullableは全項目で揃えてください。"
                            .into(),
                        "REFERENCE",
                    );
                    continue;
                }
                let type_mismatch = own_f.iter().enumerate().any(|(i, n)| {
                    let own_t = table.fields.iter().find(|f| &f.name == n).map(|f| &f.r#type);
                    let tgt_t = target_tbl
                        .fields
                        .iter()
                        .find(|f| f.name == target_f[i])
                        .map(|f| &f.r#type);
                    own_t != tgt_t
                });
                if type_mismatch {
                    add(
                        &table.source,
                        vec!["references".into(), ref_index.into()],
                        "参照元と参照先の項目の型を揃えてください。".to_string(),
                        "REFERENCE",
                    );
                }

                let mut target_keys: Vec<Vec<String>> = Vec::new();
                if let Some(pk_arr) = target_tbl
                    .source
                    .data
                    .get("primaryKey")
                    .and_then(|k| k.get("fields"))
                    .and_then(|v| v.as_array())
                {
                    target_keys.push(pk_arr.iter().map(|x| x.text()).collect());
                }
                if let Some(sks) = target_tbl
                    .source
                    .data
                    .get("secondaryKeys")
                    .and_then(|v| v.as_array())
                {
                    for sk in sks {
                        if let Some(f_arr) = sk.get("fields").and_then(|v| v.as_array()) {
                            target_keys.push(f_arr.iter().map(|x| x.text()).collect());
                        }
                    }
                }
                if !target_keys.iter().any(|k| k == &target_f) {
                    add(
                        &table.source,
                        vec!["references".into(), ref_index.into()],
                        "参照先に対応するキーがありません。".to_string(),
                        "REFERENCE",
                    );
                }

                let available: HashSet<String> = target_tbl
                    .sources
                    .iter()
                    .filter_map(|s| s.data.get("records").and_then(|v| v.as_array()))
                    .flatten()
                    .map(|r| {
                        let tuple = Data::Array(
                            target_f
                                .iter()
                                .map(|n| r.get(n).cloned().unwrap_or(Data::Undefined))
                                .collect(),
                        );
                        fingerprint(&tuple)
                    })
                    .collect();

                for (source, row, index) in &rows {
                    let vals: Vec<Data> = own_f
                        .iter()
                        .map(|n| row.get(n).cloned().unwrap_or(Data::Undefined))
                        .collect();
                    if vals.iter().all(|v| matches!(v, Data::Null)) {
                        continue;
                    }
                    let sig = fingerprint(&Data::Array(vals));
                    if !available.contains(&sig) {
                        add(
                            source,
                            vec![
                                PathKey::from("records"),
                                PathKey::from(*index),
                                PathKey::from(own_f[0].clone()),
                            ],
                            format!("参照先「{}」に対応するデータがありません。", target_tbl.name),
                            "REFERENCE",
                        );
                    }
                }
            }
        }
    }

    (snapshot, problems)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{model::default_config, yaml::parse_source};

    fn diagnose(definitions: &[&str]) -> Vec<Problem> {
        let sources = definitions
            .iter()
            .enumerate()
            .map(|(i, text)| {
                let source = parse_source(&format!("file{i}.yaml"), text, Some(i.to_string()));
                assert_eq!(source.syntax_error, None, "{text}");
                source
            })
            .collect();
        validate(
            &Snapshot {
                config: default_config("Test"),
                folders: vec![],
                sources,
            },
            "",
        )
    }

    #[test]
    fn collisions_report_both_paths_across_kinds_case_and_aliases() {
        let base = "kind: schema\ntable: foo_bar\nfields: [{name: id, type: int}]\nprimaryKey: {fields: [id]}";
        for other in [
            "kind: type\nname: FooBar\ncustom: {fields: []}",
            "kind: schema\ntable: fooBar\nfields: []",
            "kind: schema\ntable: another\ncsharpName: FOOBAR\nfields: []",
            "kind: masterValue\ntable: settings\ncsharpName: foobar\nkeyMode: number\nfields: []\nrecords: [{}]",
        ] {
            let problems = diagnose(&[base, other]);
            for id in ["0", "1"] {
                assert!(problems.iter().any(|p| p.source == id && p.message.contains("file0.yaml") && p.message.contains("file1.yaml")), "{problems:?}");
            }
        }
        assert!(
            diagnose(&["kind: type\nname: Value\nvalueObject: {underlying: string}"])
                .iter()
                .any(|p| p.code == "NAME")
        );
        for name in [
            "MemoryDatabase",
            "mastervaluedatabase",
            "DatabaseBuilder",
            "MasterMemoryTableFormatters",
            "MemoryDatabaseMasterValueExtensions",
            "class",
        ] {
            assert!(
                diagnose(&[&format!("kind: type\nname: {name}\ncustom: {{fields: []}}")])
                    .iter()
                    .any(|p| p.code == "NAME")
            );
        }
    }

    #[test]
    fn rejects_keywords_and_duplicate_generated_members() {
        let problems = diagnose(&[
            "kind: schema\ntable: item\nfields: [{name: id, type: int}, {name: foo_bar, type: int}, {name: fooBar, type: int}, {name: item, type: int}, {name: class, type: int}]\nprimaryKey: {fields: [id]}\nreferences:\n  - {name: event, fields: [id], target: {table: item, fields: [id]}}\n  - {name: ok, csharpName: return, fields: [id], target: {table: item, fields: [id]}}",
            "kind: type\nname: Size\nenum: {members: [{name: public, value: 0}]}",
            "kind: type\nname: Bits\nflags: {members: [{name: None, value: 0}, {name: enum, value: 1}]}",
            "kind: schema\ntable: other\ncsharpName: struct\nfields: []",
        ]);
        for i in [2usize, 3, 4] {
            assert!(
                problems.iter().any(|p| p.code == "FIELD"
                    && p.path == vec!["fields".into(), i.into(), "name".into()]),
                "{problems:?}"
            );
        }
        for i in 0usize..2 {
            assert!(problems
                .iter()
                .any(|p| p.code == "NAME" && p.path == vec!["references".into(), i.into()]));
        }
        assert_eq!(problems.iter().filter(|p| p.code == "ENUM").count(), 2);
        assert!(problems.iter().any(|p| p.source == "3" && p.code == "NAME"));
    }

    #[test]
    fn checks_fk_shape_before_dotnet_even_without_rows() {
        let target = "kind: schema\ntable: target\nfields: [{name: a, type: int}, {name: b, type: int}]\nprimaryKey: {fields: [a,b]}";
        for modifier in ["array: true", "nullable: true", "nullable: false"] {
            let source = format!("kind: schema\ntable: source\nfields: [{{name: id, type: int}}, {{name: a, type: int, {modifier}}}, {{name: b, type: int}}]\nprimaryKey: {{fields: [id]}}\nreferences: [{{name: parent, fields: [a,b], target: {{table: target, fields: [a,b]}}}}]");
            let problems = diagnose(&[target, &source]);
            assert_eq!(
                problems.iter().any(|p| p.code == "REFERENCE"),
                modifier != "nullable: false",
                "{problems:?}"
            );
        }
    }

    #[test]
    fn invalid_int32_keys_never_fall_back_or_wrap() {
        for key in [
            "abc",
            "1.5",
            "-1",
            "65536",
            "2147483648",
            "18446744073709551616",
            "null",
        ] {
            let errors = diagnose(&[&format!("kind: type\nname: Stats\ncustom: {{fields: [{{name: hp, type: int, key: {key}}}]}}")]);
            assert!(errors.iter().any(|p| p.code == "KEY"), "{key}: {errors:?}");
        }
        assert!(diagnose(&["kind: type\nname: Stats\ncustom: {fields: [{name: hp, type: int}, {name: label, type: string, key: 65535}]}"]).is_empty());
    }

    #[test]
    fn missing_pk_does_not_promote_first_nonunique_sk_and_keeps_sk_paths() {
        let problems = diagnose(&["kind: schema\ntable: item\nfields: [{name: id, type: int}]\nsecondaryKeys: [{fields: [id], nonUnique: true}, null, {fields: []}, {fields: [missing]}]\nrecords: [{id: 1}, {id: 1}]"]);
        assert!(!problems.iter().any(|p| p.code == "DUPLICATE"));
        for i in 1usize..=3 {
            assert!(problems
                .iter()
                .any(|p| p.path == vec!["secondaryKeys".into(), i.into()]));
        }
    }

    #[test]
    fn deep_custom_type_dag_finishes_in_linear_time() {
        let mut docs = Vec::new();
        for i in 0..24 {
            docs.push(format!(
                "kind: type\nname: T{i}\ncustom: {{fields: [{{name: a, type: T{}}}, {{name: b, type: T{}}}]}}",
                i + 1,
                i + 1
            ));
        }
        docs.push("kind: type\nname: T24\ncustom: {fields: [{name: v, type: int}]}".to_string());
        let refs: Vec<&str> = docs.iter().map(|s| s.as_str()).collect();
        assert!(diagnose(&refs).is_empty());
    }
}
