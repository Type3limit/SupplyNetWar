"""记录引擎发来的每一条消息，自己什么都不做。
用法：python recorder.py <输出文件> [在第几条 state 上停顿] [停顿的毫秒数]"""
import json
import sys
import time


def main() -> None:
    pause_at = int(sys.argv[2]) if len(sys.argv) > 2 else -1
    pause_ms = int(sys.argv[3]) if len(sys.argv) > 3 else 0
    states = 0
    with open(sys.argv[1], "w", encoding="utf-8") as record:
        for line in sys.stdin:
            record.write(line)
            record.flush()
            message = json.loads(line)
            if message["type"] == "init":
                reply = {"type": "ready"}
            elif message["type"] == "state":
                states += 1
                if states == pause_at:
                    time.sleep(pause_ms / 1000)
                reply = {"type": "commands", "tick": message["tick"], "commands": []}
            else:
                return
            sys.stdout.write(json.dumps(reply) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
