"""A real browser against the compiled order form (O1): python3 scripts/debug/o1-browser.py REPO FOLDER_FOR_PICTURES. Needs `playwright` with chromium and a build."""
import subprocess,json,os,sys,tempfile
from playwright.sync_api import sync_playwright
D=sys.argv[1]; t=tempfile.mkdtemp();
p=subprocess.Popen(["node",D+"/dist/economy/work/form/main.js",t+"/f","0","0"],stdout=subprocess.PIPE,text=True); o=json.loads(p.stdout.readline()); print(o)
open(t+"/a.csv","w").write("Name,Email,Created at,Lineitem quantity,Lineitem name,Lineitem price,Lineitem sku,Shipping City\n#1001,a@example.com,2026-03-11 14:20:44 +0300,2,<b>Tee</b>,900.00,TSHIRT-BLK-M,Nairobi\n#1002,b@example.com,03/11/2026,1,Mug,350.00,MUG-1,Nairobi\n")
open(t+"/amz.txt","w").write("order-id\tpurchase-date\tsku\tproduct-name\tquantity-purchased\tcurrency\titem-price\n1-1\t2026-03-11T08:01:02+00:00\tHB-5\tPot\t2\tUSD\t25.00\n")
try:
  with sync_playwright() as w:
    b=w.chromium.launch(); g=b.new_page(viewport={"width":420,"height":900}); sent=[]; bad=[]
    g.on("request",lambda r:sent.append(r.post_data) if r.method=="POST" else None); g.on("console",lambda m:bad.append(m.text)); g.on("pageerror",lambda e:bad.append(str(e)))
    g.goto(o["customers"]); g.set_input_files("#file",t+"/amz.txt"); g.fill("#payer","0x"+"aB"*20); g.check("[name=agreed]"); g.select_option("#c-unit_price",label="item-price"); g.click("#send"); print("amazon:",g.inner_text("#says"),"|",g.inner_text("#example"),"| posts",len(sent))
    g.set_input_files("#file",t+"/a.csv"); g.select_option("#c-region",label="Shipping City"); print("example:",g.inner_text("#example")); g.screenshot(path=sys.argv[2]+"/form1.png",full_page=True); print("too wide on a phone:",g.evaluate("document.documentElement.scrollWidth>innerWidth"))
    g.click("#send"); g.wait_for_url("**/o/*"); g.screenshot(path=sys.argv[2]+"/form2.png",full_page=True); print(sent[-1][:420]); print("leak",[x for x in sent if "example.com" in x],"console",bad)
    b.close()
finally: p.terminate(); print("exit",p.wait(10))
