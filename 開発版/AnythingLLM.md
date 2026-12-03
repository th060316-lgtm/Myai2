# Myai2 x AnythingLLM

AnythingLLM is the local conversational agent and model runner. Myai2 adds live GitHub goal context, candidate execution, independent result checking, local evidence history and optional PR evidence recording. Copilot is a development/review collaborator, not a runtime requirement. The existing direct Ollama route remains available.

## Windows Desktop setup (initial scenario)
From a checkout of the current PR branch, run:
```powershell
node "./開発版/core.test.mjs"
node "./開発版/thinking.test.mjs"
node "./開発版/install-mcp.mjs" --repo th060316-lgtm/Myai2 --major 5 --register-subissues 2,3,4
```
The installer reads the existing AnythingLLM MCP configuration, backs it up and adds only the myai2 entry, using the current Node executable and resolved GitHub CLI. It does not modify PATH or overwrite the other MCP entries. If the storage location differs use --config with the actual existing JSON file; if gh is not on PATH use --gh. GitHub CLI authentication must already allow access to the target PR. Open AnythingLLM > Agent Skills > Refresh. Use a workspace with a local tool-capable LLM. No AnythingLLM API key is needed for the MCP route.

In the workspace system prompt, optionally add the contents of workspace-guidance.md without replacing existing unrelated settings. For the first run, send: "@agent Myai2の現在の上位目標から必要な実務を判断し、実行・結果検証・証拠記録まで進めて。" If the version has always-on agent tools, omit @agent as appropriate.

Native Sub-issue links #2-#4 are currently unverified. The MCP route can prove the data task but returns TASK_ONLY_PARENT_UNVERIFIED until the native link exists. The installer --register-subissues 2,3,4 option registers the previously authorized links and verifies them without requiring an Ollama run. It validates the explicit child/parent declarations before posting. The existing run.mjs option or GitHub UI remain alternatives. Do not treat a task-only result as Major acceptance.

Evidence is stored in the local AnythingLLM plugins/myai2-evidence directory by target. myai2_record posts host-generated evidence to the designated PR and returns its URL. It is distinct from model text. Retry context if the snapshot changes. For reuse, the installer accepts different repo/major/config values; the initial group sum/count operations are scenario-specific. No automatic source-code/self-weight modification; development changes are reviewed in GitHub.

## Official interfaces
- https://docs.anythingllm.com/mcp-compatibility/desktop
- https://docs.anythingllm.com/installation-desktop/storage
- https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/copilot-code-review

Actual AnythingLLM/Windows/tool-call behavior is not yet measured. Tests are not proof of model quality. Compare a baseline and tool-assisted run on the same task and on later unseen tasks; measure correct execution, parent preservation, unsupported claims, retries, elapsed time and human interventions. Do not claim improved reasoning until actual results support it.
