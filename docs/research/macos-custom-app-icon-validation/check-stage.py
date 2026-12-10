from pathlib import Path
import subprocess,json,time,sys,os,hashlib
root=Path(__file__).parent
stage=sys.argv[1]
app=root/'tested/DeepSeek Harness Desktop.app'
checks=[('normal',['/usr/bin/codesign','--verify','--deep','--verbose=2',str(app)]),('strict',['/usr/bin/codesign','--verify','--deep','--strict','--verbose=2',str(app)]),('stapler',['/usr/bin/xcrun','stapler','validate',str(app)]),('gatekeeper',['/usr/sbin/spctl','--assess','--type','execute','--ignore-cache','--no-cache','--verbose=4',str(app)]),('distribution',['/usr/bin/syspolicy_check','distribution',str(app),'--json'])]
# 每个阶段复用同一组系统检查，记录退出状态和原始输出。
for name,command in checks:
    start=time.monotonic()
    try:
        result=subprocess.run(command,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=50)
        record={'stage':stage,'check':name,'exit':result.returncode,'seconds':round(time.monotonic()-start,2),'output':result.stdout}
    except subprocess.TimeoutExpired:
        record={'stage':stage,'check':name,'timeout_seconds':50}
    with (root/'checks.jsonl').open('a') as log: log.write(json.dumps(record)+'\n')
    print(json.dumps(record),flush=True)
metadata={'stage':stage,'bundle_entries':[p.name for p in app.iterdir()],'bundle_xattrs':subprocess.check_output(['/usr/bin/xattr',str(app)],text=True).splitlines()}
with (root/'checks.jsonl').open('a') as log: log.write(json.dumps(metadata)+'\n')
print(json.dumps(metadata),flush=True)
