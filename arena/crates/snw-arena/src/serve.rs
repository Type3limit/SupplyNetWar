use std::io::{self, BufRead, Write};

use snw_bots::Bot;
use snw_protocol::{EngineMessage, ScriptMessage};

pub fn serve(mut bot: Box<dyn Bot>) -> io::Result<()> {
    let stdin = io::stdin().lock();
    let mut stdout = io::stdout().lock();
    for line in stdin.lines() {
        let message: EngineMessage = serde_json::from_str(&line?).map_err(io::Error::other)?;
        let reply = match message {
            EngineMessage::Init(init) => {
                bot.on_init(&init);
                ScriptMessage::Ready
            }
            EngineMessage::State(state) => ScriptMessage::Commands(bot.on_state(&state)),
            EngineMessage::End(_) => {
                let mut stderr = io::stderr().lock();
                for conduct in bot.conduct() {
                    writeln!(stderr, "行为约束 {}：{}", conduct.rule, if conduct.kept { "遵守" } else { "违反" })?;
                }
                return Ok(());
            }
        };
        serde_json::to_writer(&mut stdout, &reply).map_err(io::Error::other)?;
        stdout.write_all(b"\n")?;
        stdout.flush()?;
    }
    Ok(())
}
