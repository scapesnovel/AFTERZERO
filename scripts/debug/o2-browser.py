"""The order page in a real browser with the compiled form (O2): python3 scripts/debug/o2-browser.py REPO FOLDER_FOR_PICTURES. A pretend node pays when told to. Needs `playwright` with chromium and a build."""
import http.server,json,subprocess,sys,tempfile,threading,time,urllib.request,hashlib
from playwright.sync_api import sync_playwright
D,OUT=sys.argv[1:3]; t=tempfile.mkdtemp(); OWNER="0x"+"1c"*20; PAYER="0x"+"ab"*20; USDC="0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
born=int(time.time())-86400; paid=[]; ahead=0; wide=lambda n:"0x%064x"%n; stamp=lambda n:born+n*2; head=lambda:(int(time.time())+ahead-born)//2
log=lambda p:dict(address=USDC,topics=["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",wide(int(PAYER,16)),wide(int(OWNER,16))],data=wide(p["cents"]*10000),blockNumber=hex(p["block"]),transactionHash=wide(7<<200),logIndex="0x0",removed=False)
def says(m,p):
    if m=="eth_chainId": return hex(8453)
    if m=="eth_getBlockByNumber": n=head()-600 if p[0]=="finalized" else int(p[0],16); return dict(number=hex(n),hash=wide((1<<200)+n),timestamp=hex(stamp(n)))
    if m=="eth_getLogs": return [log(x) for x in paid if int(p[0]["fromBlock"],16)<=x["block"]<=int(p[0]["toBlock"],16)]
    x=paid[0]; return dict(transactionHash=wide(7<<200),status="0x1",blockNumber=hex(x["block"]),blockHash=wide((1<<200)+x["block"]),logs=[log(x)])
class Node(http.server.BaseHTTPRequestHandler):
    def do_POST(s):
        q=json.loads(s.rfile.read(int(s.headers["content-length"]))); b=json.dumps(dict(jsonrpc="2.0",id=q["id"],result=says(q["method"],q["params"]))).encode(); s.send_response(200); s.send_header("content-length",str(len(b))); s.end_headers(); s.wfile.write(b)
    def log_message(s,*a): pass
node=http.server.ThreadingHTTPServer(("127.0.0.1",0),Node); threading.Thread(target=node.serve_forever,daemon=True).start()
def start():
    code=f"const n=Date.now;Date.now=()=>n()+{ahead}*1000;process.argv.splice(1,process.argv.length,'main','{t}/f','{ports[0]}','{ports[1]}','{OWNER}','http://127.0.0.1:{node.server_port}');await import('file://{D}/dist/economy/work/form/main.js')"
    p=subprocess.Popen(["node","--input-type=module","-e",code],stdout=subprocess.PIPE,text=True); return p,json.loads(p.stdout.readline())
ports=[0,0]; p,o=start(); ports=[int(o[k].rsplit(":",1)[1]) for k in ("customers","afterzero")]
PACK=f"""import {{runStage}} from 'file://{D}/dist/economy/isolate.js';import {{cleanShopOrders}} from 'file://{D}/dist/economy/shop-orders.js';import {{verifyCleanup}} from 'file://{D}/dist/economy/verify.js';import {{packageOf}} from 'file://{D}/dist/economy/work/delivery.js';import {{sha256}} from 'file://{D}/dist/economy/work/store.js';import fs from 'node:fs';
const input=fs.readFileSync(0,'utf8'),candidate=JSON.parse(runStage(cleanShopOrders,input));process.stdout.write(packageOf(JSON.stringify({{source:input,candidate,evidence:verifyCleanup(input,candidate,sha256(['work-input-1',input]))}}),'synthetic').archive)"""
def deliver(key):
    q=json.load(urllib.request.urlopen(o["afterzero"]+"/v1/requests"))["requests"][0]; z=subprocess.run(["node","--input-type=module","-e",PACK],input=q["input"].encode(),capture_output=True,check=True).stdout
    urllib.request.urlopen(urllib.request.Request(o["afterzero"]+"/v1/deliveries",z,{"content-type":"application/zip","idempotency-key":key*64,"work-sha256":hashlib.sha256(z).hexdigest(),"work-request":q["id"]})).read(); return z,q["priceCents"]
try:
  with sync_playwright() as w:
    b=w.chromium.launch(); g=b.new_page(viewport={"width":420,"height":900}); bad=[]; g.on("console",lambda m:bad.append(m.text)); g.on("pageerror",lambda e:bad.append(str(e)))
    def order(n):
        open(t+"/a.csv","w").write(f"Order,Date,SKU,Qty,Price\n#{n},2026-03-11,MUG-{n},2,9.50\n#{n},2026-03-11,MUG-{n},2,9.50\n"); g.goto(o["customers"]); g.set_input_files("#file",t+"/a.csv"); g.select_option("#c-unit_price",label="Price"); g.select_option("#c-order_date",label="Date"); g.fill("#payer",PAYER); g.check("[name=agreed]"); g.click("#send"); g.wait_for_url("**/o/*")
    order(1); deliver("a"); g.reload(); g.screenshot(path=OUT+"/pay.png",full_page=True); print("pay:",OWNER in g.content(),"| too wide:",g.evaluate("document.documentElement.scrollWidth>innerWidth"))
    g.click("button.no"); g.wait_for_load_state(); print("no thanks:",g.inner_text("h1"),"|",g.inner_text("main p:nth-of-type(2)"))
    order(2); z,cents=deliver("b"); mine=g.url; paid.append(dict(block=head()+30,cents=cents)); p.terminate(); p.wait(10); ahead=1800; p,o=start()
    for _ in range(50):
        g.goto(mine)
        if g.locator("a.get").count(): break
        time.sleep(.1)
    g.screenshot(path=OUT+"/paid.png",full_page=True)
    with g.expect_download() as d: g.click("a.get")
    print("download:",d.value.suggested_filename,"same bytes:",open(d.value.path(),"rb").read()==z,"| console",bad); b.close()
finally: p.terminate(); print("exit",p.wait(10))
