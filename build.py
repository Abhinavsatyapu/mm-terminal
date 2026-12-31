import re
sh=open('src/shell.html').read()
core=open('src/core.js').read()
app='\n'.join(open('src/'+f).read() for f in ['app1_data.js','app2_engines.js','app3_trade.js','app5_plan.js','app6_pages.js','app7_auto.js','app8_desk.js','app9_dip.js','app10_tick.js','app11_turns.js','app12_mldip.js','app4_ui.js'])
sh=sh.replace('<script>/*CORE*/</script>','<script>\n'+core+'\n</script>').replace('<script>/*APP*/</script>','<script>\n'+app+'\n</script>')
import hashlib
bid=hashlib.sha1(sh.encode()).hexdigest()[:10]
sh=sh.replace('__BUILD_ID__',bid)
print(len(sh), bid)

import os
os.makedirs('cloudflare/public',exist_ok=True)
open('cloudflare/public/index.html','w').write(sh)
