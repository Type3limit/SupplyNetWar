"""按资料包的 schema 校验记录下来的消息。用法：python validate.py <schema 目录> <消息文件>"""
import json
import sys
from pathlib import Path

import jsonschema


def main() -> int:
    schema_dir, record = Path(sys.argv[1]), Path(sys.argv[2])
    validators = {}
    counts: dict[str, int] = {}
    for number, line in enumerate(record.read_text(encoding="utf-8").splitlines(), start=1):
        message = json.loads(line)
        kind = message["type"]
        if kind not in validators:
            schema = json.loads((schema_dir / f"{kind}.schema.json").read_text(encoding="utf-8"))
            validators[kind] = jsonschema.Draft202012Validator(schema)
        errors = sorted(validators[kind].iter_errors(message), key=lambda error: list(error.path))
        if errors:
            print(f"第 {number} 条 {kind} 消息不符合格式：{errors[0].message}（位置 {list(errors[0].path)}）")
            return 1
        counts[kind] = counts.get(kind, 0) + 1
    print(json.dumps(counts, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
