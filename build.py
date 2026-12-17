import re
sh=open('src/shell.html').read()
core=open('src/core.js').read()
app='\n'.join(open('src/'+f).read() for f in ['app1_data.js','app2_engines.js','app3_trade.js','app5_plan.js','app4_ui.js'])
sh=sh.replace('<script>/*CORE*/</script>','<script>\n'+core+'\n</script>').replace('<script>/*APP*/</script>','<script>\n'+app+'\n</script>')
print(len(sh))

import os
os.makedirs('cloudflare/public',exist_ok=True)
open('cloudflare/public/index.html','w').write(sh)
