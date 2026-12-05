"""Disposable artifact/build checks. This deliberately cannot start a staging service."""
import argparse
import hashlib
import io
import json
import os
import re
from urllib.parse import urlparse, unquote
from pathlib import Path
import secrets
import shutil
import subprocess
import tarfile
import time
import traceback


def verify_build_capacity(build_memory_mib, docker_memory_bytes):
    if build_memory_mib == 4096 and docker_memory_bytes < 6 * 1024 ** 3:
        raise RuntimeError("4 GiB trial requires at least 6 GiB Docker VM memory; no host settings changed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--confirm-disposable-artifact", action="store_true", required=True)
    parser.add_argument("--platform", choices=["linux/arm64", "linux/amd64"], default="linux/arm64")
    parser.add_argument("--build-memory-mib", type=int, choices=[1536, 2048, 3072, 4096], default=2048)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--qualify", action="store_true")
    modes.add_argument("--navigate", action="store_true")
    modes.add_argument("--private", action="store_true")
    modes.add_argument("--native-https", action="store_true")
    parser.add_argument("--native-certificate-dir")
    parser.add_argument("--native-auth", action="store_true")
    options = parser.parse_args()
    if options.native_auth and not options.native_https:
        parser.error("--native-auth requires --native-https")
    if options.native_https != bool(options.native_certificate_dir):
        parser.error("--native-https requires exactly one --native-certificate-dir")
    platform = options.platform
    architecture = platform.split("/")[1]
    memory_bytes = options.build_memory_mib * 1024 * 1024
    lib_arch = "aarch64-linux-gnu" if architecture == "arm64" else "x86_64-linux-gnu"
    os.umask(0o077)
    repo = Path.cwd().resolve()
    assert (repo / "AGENTS.md").is_file()
    assert json.loads((repo / "package.json").read_text())["name"] == "unlinked"
    run = secrets.token_hex(6)
    name = f"unlinked-artifact-{run}"
    label = "org.unlink.artifact-rehearsal"
    root = repo / ".tmp" / name
    root.mkdir(mode=0o700)
    report = repo / ".tmp" / "phase-2i5" / f"artifact-{run}"
    report.mkdir(parents=True, mode=0o700)
    docker = "/Applications/Docker.app/Contents/Resources/bin/docker"
    env = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR") if k in os.environ}
    env["PATH"] = str(Path(docker).parent) + os.pathsep + env.get("PATH", "")
    created = {"builder": False, "network": False, "image": False, "base": False}
    probes = []
    result = {"id": run, "readiness": "NO_GO", "checks": [], "stage": "context", "result": "FAILED"}
    started = time.monotonic()

    def dock(args, *, data=None, timeout=45, log=None, extra_environment=None):
        if log:
            result["stage"] = log
        value = subprocess.run([docker, "--context", "desktop-linux", *args], input=data,
                               capture_output=True, timeout=timeout, env={**env, **(extra_environment or {})})
        if log:
            (report / f"{log}.log").write_bytes(value.stdout + value.stderr)
        if value.returncode:
            raise RuntimeError("Docker command failed; inspect private stage log")
        return value.stdout

    def check(title):
        result["checks"].append(title)
        result["stage"] = title

    def owned(kind, target):
        entry = json.loads(dock([kind, "inspect", target]))[0]
        labels = entry.get("Config", {}).get("Labels", {}) if kind != "network" else entry.get("Labels", {})
        assert labels.get(label) == run

    def runtime(args, *, extra_env=None, log=None):
        probe = f"{name}-probe-{len(probes)}"
        flags = ["create", "--platform", platform, "--name", probe, "--network=none", "--read-only", "--cap-drop=ALL",
                 "--security-opt=no-new-privileges", "--user=1000:1000", "--cpus=1",
                 "--memory=512m", "--memory-swap=512m", "--pids-limit=64",
                 "--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=16777216", "--label", f"{label}={run}"]
        for key in (extra_env or {}):
            flags += ["--env", key]
        dock([*flags, name, *args], extra_environment=extra_env)
        probes.append(probe)
        inspected = json.loads(dock(["inspect", probe]))[0]
        assert inspected["Config"]["User"] == "1000:1000"
        assert inspected["HostConfig"]["ReadonlyRootfs"] and inspected["HostConfig"]["NetworkMode"] == "none"
        assert inspected["HostConfig"]["CapDrop"] == ["ALL"]
        assert "no-new-privileges" in inspected["HostConfig"]["SecurityOpt"]
        assert not inspected["HostConfig"].get("PortBindings") and not inspected["Mounts"]
        value = subprocess.run([docker, "--context", "desktop-linux", "start", "--attach", probe],
                               capture_output=True, timeout=45, env=env)
        if log:
            (report / f"{log}.log").write_bytes(value.stdout + value.stderr)
        return value

    try:
        context = json.loads(dock(["context", "inspect", "desktop-linux"]))[0]
        assert context["Endpoints"]["docker"]["Host"] == "unix://" + env["HOME"] + "/.docker/run/docker.sock"
        if options.build_memory_mib == 4096:
            result["stage"] = "host capacity for 4 GiB trial"
            result["dockerMemoryBytes"] = json.loads(dock(["info", "--format", "{{json .}}"]))["MemTotal"]
            verify_build_capacity(options.build_memory_mib, result["dockerMemoryBytes"])
        lock = json.loads((repo / "ops/staging-rehearsal/node-image.lock.json").read_text())
        if architecture == "amd64":
            lock = lock["amd64"]
        image = json.loads(dock(["image", "inspect", lock["image"]]))[0]
        assert image["Architecture"] == architecture and image["Os"] == "linux"
        result["baseImage"] = lock["image"]
        result["platform"] = platform
        build_flags = ["--platform", platform, "--build-arg", "NODE_IMAGE=" + lock["image"], "--build-arg", "LIB_ARCH=" + lib_arch]
        result["commit"] = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
        if architecture == "amd64":
            build_flags += ["--build-arg", "CRYPTO_IMAGE=" + lock["cryptoImage"]]
        # Export only reviewed tracked build inputs; never the checkout's .env or data.
        # The existing strict build also typechecks scripts importing synthetic fixtures.
        roots = ["package.json", "package-lock.json", "next.config.ts", "prisma.config.ts", "tsconfig.json", "src", "public", "prisma", "scripts", "tests"]
        archive = subprocess.check_output(["git", "archive", "HEAD", "--", *roots])
        with tarfile.open(fileobj=io.BytesIO(archive)) as source, tarfile.open(root / "source.tar", "w") as output:
            directory = tarfile.TarInfo("work")
            directory.type = tarfile.DIRTYPE
            directory.uid = directory.gid = 1000
            directory.mode = 0o755
            output.addfile(directory)
            for entry in source:
                assert not entry.issym() and not entry.islnk() and ".." not in Path(entry.name).parts
                assert not any(p in {".env", ".git", ".secrets", "node_modules", ".tmp"} for p in Path(entry.name).parts)
                if entry.name in {"next.config.ts", "src/components/app-navigation.tsx"}:
                    override = (repo / entry.name).read_bytes()
                    result.setdefault("sourceOverrides", {})[entry.name] = hashlib.sha256(override).hexdigest()
                    if entry.name == "next.config.ts":
                        result["nextConfigSha256"] = hashlib.sha256(override).hexdigest()
                    entry.size = len(override)
                else:
                    override = None
                entry.name = "work/" + entry.name
                entry.uid = entry.gid = 1000
                entry.uname = entry.gname = "node"
                output.addfile(entry, io.BytesIO(override) if override is not None else source.extractfile(entry) if entry.isfile() else None)
        committed_lock = subprocess.check_output(["git", "show", "HEAD:package-lock.json"])
        result["lockfileSha256"] = hashlib.sha256(committed_lock).hexdigest()
        check("reviewed source export without local secrets/data")
        shutil.copyfile(repo / "ops/staging-rehearsal/Dockerfile", root / "Dockerfile")
        dock(["build", *build_flags, "--network=none", "--pull=false", "--target=builder-base", "--label", f"{label}={run}", "-t", name + "-base", str(root)], timeout=180, log="builder-image")
        created["base"] = True
        dock(["network", "create", "--label", f"{label}={run}", name])
        created["network"] = True
        dock(["create", "--platform", platform, "--name", name, "--label", f"{label}={run}", "--network", name,
              "--user=1000:1000", "--cap-drop=ALL", "--security-opt=no-new-privileges",
              "--cpus=2", "--memory=" + str(memory_bytes), "--memory-swap=" + str(memory_bytes), "--pids-limit=256", "--restart=no",
              "--tmpfs=/tmp:rw,nosuid,nodev,size=67108864", "--workdir=/home/node",
              "--env=NEXT_TELEMETRY_DISABLED=1", "--env=NODE_OPTIONS=--max-old-space-size=1024",
              name + "-base", "node", "-e", "setInterval(()=>{},1000)"])
        created["builder"] = True
        dock(["cp", "--archive", "-", name + ":/home/node"], data=(root / "source.tar").read_bytes())
        dock(["start", name])
        inspected = json.loads(dock(["inspect", name]))[0]
        assert inspected["HostConfig"]["Memory"] == memory_bytes
        assert inspected["HostConfig"]["MemorySwap"] == memory_bytes
        assert inspected["HostConfig"]["NanoCpus"] == 2000000000
        assert not inspected["Mounts"] or all(m["Type"] == "tmpfs" for m in inspected["Mounts"])
        assert not inspected["NetworkSettings"]["Ports"]
        result["builderLimits"] = {"cpu": 2, "memoryBytes": memory_bytes, "pids": 256, "scratchBytes": 67108864, "nodeHeapMiB": 1024}
        result["stage"] = "locked dependency install"
        dock(["exec", "--workdir=/home/node/work", name, "npm", "ci", "--no-audit", "--no-fund"], timeout=600, log="npm-ci")
        check("clean lockfile dependency install")
        result["installCgroup"] = json.loads(dock(["exec", name, "node", "-e", "const f=require('node:fs');console.log(JSON.stringify(Object.fromEntries(['memory.peak','memory.events','cpu.stat'].map(p=>[p,f.readFileSync('/sys/fs/cgroup/'+p,'utf8')]))));"]))
        # Package fetching needs outbound registry access; the build itself has none.
        dock(["network", "disconnect", name, name])
        assert not json.loads(dock(["inspect", name]))[0]["NetworkSettings"]["Networks"]
        result["stage"] = "offline Linux production build"
        build_started = time.monotonic()
        samples = []
        with (report / "linux-build.log").open("wb") as build_log:
            build = subprocess.Popen([docker, "--context", "desktop-linux", "exec", "--workdir=/home/node/work", "--env=UNLINKED_ARTIFACT_BUILD=standalone", name, "npm", "run", "build"], stdout=build_log, stderr=subprocess.STDOUT, env=env)
            try:
                while build.poll() is None:
                    sample = json.loads(dock(["exec", name, "node", "-e", "const f=require('node:fs');const s=f.readFileSync('/sys/fs/cgroup/memory.stat','utf8');console.log(JSON.stringify({current:Number(f.readFileSync('/sys/fs/cgroup/memory.current','utf8')),anon:Number(s.match(/^anon (\\d+)/m)[1]),file:Number(s.match(/^file (\\d+)/m)[1])}));"]))
                    samples.append(sample)
                    if time.monotonic() - build_started > 600:
                        raise TimeoutError("Bounded build timeout")
                    time.sleep(2)
                assert build.returncode == 0, "Build failed; see preserved log"
            finally:
                if build.poll() is None:
                    build.kill()
                    build.wait()
        result["buildMs"] = round((time.monotonic() - build_started) * 1000)
        result["buildMemorySamples"] = samples
        metrics = dock(["exec", name, "node", "-e", "const f=require('node:fs');console.log(JSON.stringify(Object.fromEntries(['memory.peak','memory.events','cpu.stat','pids.peak'].map(p=>[p,f.readFileSync('/sys/fs/cgroup/'+p,'utf8')]))));"])
        result["builderCgroup"] = json.loads(metrics)
        assert b"failed to detect the libssl/openssl version" not in (report / "linux-build.log").read_bytes()
        assert b"failed to detect the libssl/openssl version" not in (report / "npm-ci.log").read_bytes()
        check("Linux " + architecture + " production build without network, secrets or Prisma OpenSSL warning")
        assembly = """const f=require('node:fs');const p=require('node:path');
const source='.next/standalone';if(!f.existsSync(source+'/server.js'))throw Error('Standalone server missing');
for(const tool of ['prisma','typescript','tsx','eslint','@playwright/test','playwright','playwright-core','@prisma/engines','picomatch','micromatch'])if(f.existsSync(source+'/node_modules/'+tool))throw Error('Build/test CLI retained: '+tool);
f.cpSync(source,'/home/node/artifact',{recursive:true,verbatimSymlinks:true});
for(const [src,dst] of [['public','public'],['.next/static','.next/static']])f.cpSync(src,p.join('/home/node/artifact',dst),{recursive:true});
const packages=[];function walk(dir){for(const item of f.readdirSync(dir,{withFileTypes:true})){const file=p.join(dir,item.name);if(item.isSymbolicLink())throw Error('Unexpected symbolic link');if(item.isDirectory())walk(file);else if(item.name==='package.json'){const v=JSON.parse(f.readFileSync(file));packages.push({path:file.replace('/home/node/artifact/',''),name:v.name,version:v.version});}}}walk('/home/node/artifact/node_modules');
console.log(JSON.stringify({packages}));
"""
        inventory = dock(["exec", "--workdir=/home/node/work", name, "node", "-e", assembly], timeout=120, log="assemble")
        result["runtimePackages"] = json.loads(inventory)["packages"]
        check("strict traced artifact excludes development/test CLIs without pruning native optional dependencies")
        (root / "artifact").mkdir()
        dock(["cp", name + ":/home/node/artifact/.", str(root / "artifact")], timeout=120)
        for rel in ["scripts/staging-preflight-policy.ts", "ops/staging-rehearsal/gate.mjs"]:
            if rel == "scripts/staging-preflight-policy.ts":
                assert (repo / rel).read_bytes() == subprocess.check_output(["git", "show", "HEAD:" + rel])
            target = root / "artifact" / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(repo / rel, target)
        shutil.copyfile(repo / "ops/staging-rehearsal/Dockerfile", root / "Dockerfile")
        links = []
        inventory = []
        for file in (root / "artifact").rglob("*"):
            relative = file.relative_to(root / "artifact").as_posix()
            if file.is_symlink():
                assert relative.startswith(".next/node_modules/")
                assert file.resolve().is_relative_to(root / "artifact" / "node_modules")
                links.append(relative)
            elif file.is_file():
                assert not relative.startswith((".env", ".git/", ".secrets/", ".tmp/", "tests/", "prisma/", ".next/cache/", ".next/types/", ".next/dev/")), "Forbidden artifact data"
                inventory.append({"path": relative, "bytes": file.stat().st_size, "sha256": hashlib.sha256(file.read_bytes()).hexdigest()})
        # Compare privately against configured local credentials without exporting them.
        private_values = set()
        for config in repo.glob(".env*"):
            if not config.is_file() or config.is_symlink():
                continue
            for line in config.read_text().splitlines():
                if "=" not in line or line.lstrip().startswith("#"):
                    continue
                key, value = line.split("=", 1)
                value = value.strip().strip('"').strip("'")
                if re.search(r"SECRET|PASSWORD|KEY|DATABASE_URL|ADMIN_URL", key) and len(value) >= 12 and "REPLACE" not in value:
                    private_values.add(value.encode())
                    password = urlparse(value).password if "://" in value else None
                    if password and len(unquote(password)) >= 12:
                        private_values.add(unquote(password).encode())
        pem = re.compile(rb"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----(?:\\[rn]|[\r\n\t ])+(?:[A-Za-z0-9+/=]|\\[rn]|[\r\n\t ]){64,}-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----")
        synthetic_pem = b"-----BEGIN PRIVATE KEY-----\n" + b"A" * 64 + b"\n-----END PRIVATE KEY-----"
        assert pem.search(synthetic_pem) and pem.search(json.dumps(synthetic_pem.decode()).encode())
        assert not pem.search(b'const marker="-----BEGIN PRIVATE KEY-----";')
        for entry in inventory:
            data = (root / "artifact" / entry["path"]).read_bytes()
            assert not any(value in data for value in private_values), "Private configured value found in artifact"
            assert not pem.search(data), "Private key found in artifact"
        result["artifactSecretReview"] = {"files": len(inventory), "privateValuesChecked": len(private_values), "matches": 0}
        (report / "artifact-inventory.json").write_text(json.dumps(inventory, indent=2))
        result["artifactFileCount"] = len(inventory)
        result["vendoredGlobFiles"] = [entry for entry in inventory if "picomatch" in entry["path"] or "micromatch" in entry["path"]]
        result["validatedRelativeAliases"] = links
        result["artifactBytes"] = sum(p.stat().st_size for p in (root / "artifact").rglob("*") if p.is_file())
        result["controlHashes"] = {p: hashlib.sha256((repo / p).read_bytes()).hexdigest() for p in ["scripts/staging-artifact-rehearsal.py", "scripts/isolated-artifact-runtime.ts", "scripts/artifact-navigation-smoke.mjs", "scripts/private-pg-bridge.ts", "ops/staging-rehearsal/private-pg-agent.mjs", "ops/staging-rehearsal/local-runtime.mjs", "scripts/staging-preflight-policy.ts", "ops/staging-rehearsal/gate.mjs", "ops/staging-rehearsal/Dockerfile", "ops/staging-rehearsal/node-image.lock.json"]}
        dock(["build", *build_flags, "--network=none", "--pull=false", "--label", f"{label}={run}", "-t", name, str(root)], timeout=180, log="package-image")
        created["image"] = True
        runtime_image = json.loads(dock(["image", "inspect", name]))[0]
        result["runtimeImageId"] = runtime_image["Id"]
        result["runtimeImageBytes"] = runtime_image["Size"]
        check("private immutable runtime artifact assembled")
        # Build and service budgets are separate; release the idle builder before load probes.
        dock(["stop", "--time=5", name])
        smoke = runtime(["node", "--input-type=module", "-e", "import fs from 'node:fs';import sharp from 'sharp';if(process.getuid()!==1000||process.arch!=='" + ("arm64" if architecture == "arm64" else "x64") + "'||fs.existsSync('/var/run/docker.sock')||fs.existsSync('/app/.env'))throw Error('Unsafe artifact');const data=await sharp({create:{width:2,height:2,channels:3,background:'#ffffff'}}).webp().toBuffer();console.log(JSON.stringify({node:process.version,arch:process.arch,uid:process.getuid(),sharp:sharp.versions.sharp,webpBytes:data.length,next:JSON.parse(fs.readFileSync('node_modules/next/package.json')).version,nativeTypeScript:process.features.typescript}));"], log="runtime-smoke")
        assert smoke.returncode == 0
        result["runtime"] = json.loads(smoke.stdout)
        assert result["runtime"]["node"] == lock["nodeVersion"]
        check("non-root native runtime/config/Sharp load without dev dependencies")
        denial = runtime([], log="preflight-denial")
        assert denial.returncode == 1 and json.loads(denial.stdout)["readiness"] == "NO_GO"
        assert not denial.stderr
        check("default artifact startup denied by unchanged staging preflight")
        invalid = runtime([], extra_env={"NODE_ENV": "production", "NODE_TLS_REJECT_UNAUTHORIZED": "0", "BETTER_AUTH_SECRET": "synthetic-private-value-not-a-real-secret", "AUTH_BASE_URL": "http://invalid.invalid"}, log="invalid-config")
        assert invalid.returncode == 1 and b"synthetic-private-value" not in invalid.stdout + invalid.stderr
        assert any(c["id"] == "tls_environment" and c["status"] == "BLOCKED" for c in json.loads(invalid.stdout)["checks"])
        check("invalid production configuration denied without secret output")
        proposed = {"NODE_ENV": "production", "STAGING_DATABASE_NAME": "unlinked_staging_review", "STAGING_DATABASE_HOST": "db.private.invalid", "STAGING_DATABASE_CA": "/run/config/ca.crt", "AUTH_BASE_URL": "https://staging.invalid", "BETTER_AUTH_SECRET": secrets.token_hex(32), "AUTH_MAIL_TRANSPORT": "resend", "AUTH_EMAIL_FROM": "Unlink <accounts@staging.invalid>", "RESEND_API_KEY": "re_" + secrets.token_hex(32), "AUTH_TRUSTED_IP_HEADER": "x-real-ip"}
        for role in ["content", "identity", "auth", "onboarding", "writer", "safety", "moderation", "lifecycle", "curator", "insider", "activation"]:
            proposed[f"{role.upper()}_DATABASE_URL"] = f"postgresql://unlinked_staging_review_{role}:{secrets.token_hex(32)}@db.private.invalid:5432/unlinked_staging_review?sslmode=verify-full&sslrootcert=%2Frun%2Fconfig%2Fca.crt"
        complete = runtime([], extra_env=proposed, log="syntactic-manifest-denial")
        assert complete.returncode == 1
        payload = json.loads(complete.stdout)
        assert payload["readiness"] == "NO_GO" and sum(c["status"] == "CONFIG_ONLY" for c in payload["checks"]) == 19
        assert all(value.encode() not in complete.stdout + complete.stderr for value in proposed.values() if len(value) >= 32)
        check("syntactically complete synthetic manifest cannot override missing approvals/implementations")
        result["stage"] = "isolated production-mode application runtime"
        harness = subprocess.run(["node", "--import", "tsx", "scripts/isolated-artifact-runtime.ts", "--confirm-disposable-runtime", name, *(["--native-auth" if options.native_auth else "--native-https", options.native_certificate_dir] if options.native_https else ["--qualify"] if options.qualify else ["--navigate"] if options.navigate else ["--private"] if options.private else [])], capture_output=True, timeout=600, env=env)
        (report / "isolated-runtime.log").write_bytes(harness.stdout + harness.stderr)
        assert harness.returncode == 0, "Isolated runtime failed; see preserved report"
        check("isolated production-mode HTTP, SCRAM/TLS, ownership and shutdown checks")
        result["result"] = "COMPONENT_CHECKS_PASSED"
        result["appServerStarted"] = True
        result["applicationReadiness"] = "LOCAL_RUNTIME_VERIFIED_NOT_STAGING"
    except Exception as error:
        if created["builder"]:
            try:
                result["builderFailureState"] = json.loads(dock(["inspect", name]))[0]["State"]
                if result["builderFailureState"]["Running"]:
                    result["builderFailureCgroup"] = json.loads(dock(["exec", name, "node", "-e", "const f=require('node:fs');console.log(JSON.stringify(Object.fromEntries(['memory.peak','memory.events','cpu.stat'].map(p=>[p,f.readFileSync('/sys/fs/cgroup/'+p,'utf8')]))));"]))
            except Exception:
                result["builderFailureState"] = {"unavailable": True}
        result["failureType"] = type(error).__name__
        result["failureLocation"] = [{"file": Path(frame.filename).name, "line": frame.lineno} for frame in traceback.extract_tb(error.__traceback__)]
        if isinstance(error, AssertionError):
            result["failureReason"] = str(error)
        print(json.dumps({"status": "FAILED", "stage": result["stage"], "report": str(report.relative_to(repo))}), flush=True)
    finally:
        failures = []
        for probe in probes:
            try:
                owned("container", probe)
                dock(["rm", "-f", probe])
            except Exception:
                failures.append(probe)
        for key, kind, args in [("builder", "container", ["rm", "-f", name]), ("network", "network", ["network", "rm", name]), ("image", "image", ["image", "rm", name]), ("base", "image", ["image", "rm", name + "-base"])]:
            if created[key]:
                try:
                    owned(kind, name + "-base" if key == "base" else name)
                    dock(args, timeout=60)
                except Exception:
                    failures.append(key)
        if not failures:
            shutil.rmtree(root)
        result["cleanup"] = "VERIFIED" if not failures else "BLOCKED"
        result["cleanupFailures"] = failures
        result["durationMs"] = round((time.monotonic() - started) * 1000)
        (report / "results.json").write_text(json.dumps(result, indent=2))
        print(json.dumps({"result": result["result"], "checks": len(result["checks"]), "readiness": "NO_GO", "cleanup": result["cleanup"], "report": str(report.relative_to(repo))}), flush=True)
    return 0 if result["result"] == "COMPONENT_CHECKS_PASSED" and not result["cleanupFailures"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
