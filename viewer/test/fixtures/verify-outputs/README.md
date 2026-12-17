# Recorded verification outputs (steady-console phase 17)

Real output, kept as it was printed, for the failure identities (`failureIds`,
#566) and the machine's own errors (`environmentOf`, #479, #560). The four test
runners' files and `docker-down-api.txt` were recorded on 2026-12-12 on macOS 27
(arm64), each from a scratch project of its own; only the scratch directory was
rewritten (`/home/dev/…`) and the runners' warnings that name the machine were
dropped. `docker-down-daemon.txt` and `node-package-json-reader.txt` are the
issue threads' own output, as the issues quote it. Nothing else is edited.

| File | Recorded from | What it pins |
|---|---|---|
| `pytest-short-summary.txt` | pytest 8.4.2, `pytest -rfE` over three failing tests (an assertion, a parametrised id with ` - ` inside its brackets, an error in a fixture) | the `FAILED <nodeid>` and `ERROR <nodeid>` summary lines; the id is the text before ` - `, brackets kept whole |
| `pytest-short-summary.color.txt` | the same run with `--color=yes` | the colour codes pytest writes INSIDE node ids are dropped: the same three ids |
| `vitest-run.txt` | vitest 4.1.10, `NO_COLOR=1 vitest run` — a file that fails to import and a nested `describe` | `FAIL  <file> > <describe> > <test>`, and a file-level `FAIL  <file> [ <file> ]` |
| `jest-run.txt` | jest 29.7.0, `npx jest --ci` — a suite that fails to run, a nested test and a top-level one | `● <describe> › <test>`, `● Test suite failed to run` named with its file, `● Console` never an id |
| `playwright-run.txt` | Playwright, `--retries=1`, project `chromium` — two failing tests, one inside a `describe` | the summary entries after `N failed`, `:line:col` dropped: a retry's second listing is the same id |
| `docker-down-daemon.txt` | the #470/#479 threads' `task verify:local`, quoted: its `docker compose up` met a stopped engine (the classic CLI's words) | `Cannot connect to the Docker daemon` → `DOCKER_DOWN` |
| `docker-down-api.txt` | this machine's Docker CLI with `DOCKER_HOST` at a socket that is not there | the newer CLI's `failed to connect to the docker API at …` → `DOCKER_DOWN` |
| `node-package-json-reader.txt` | the #560 thread's `task platform-map:check`, quoted: a nested `hetzner/` never installed | the only words were node's `package_json_reader:301` — the tree, not the clock, says the machine |
