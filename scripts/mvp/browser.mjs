import { chromium } from "../../.test-results/node_modules/playwright-core/index.mjs";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import {site,seed} from "./local.mjs";

const widths=[[360,800],[390,844],[768,1024],[820,1180],[1024,768],[1440,900]];
const app=await site();
const report=[];
let browser;
try {
  await seed(app.db);
  browser=await chromium.launch({headless:true,args:["--disable-background-networking"]});
  console.log(browser.version());
  const origin=app.url.origin;
  for(const [width,height] of widths){
    const context=await browser.newContext({viewport:{width,height},isMobile:width<1000,hasTouch:width<1000,serviceWorkers:"block"});
    const errors=[],external=new Set();
    await context.route("**/*",route=>{
      const url=new URL(route.request().url());
      if(url.origin===origin)return route.continue();
      external.add(url.host);
      return route.abort();
    });
    const page=await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror",e=>errors.push(e.message.slice(0,150)));
    const open=async(path,status=200)=>{
      const response=await page.goto(origin+path);
      assert.equal(response.status(),status,path);
    };
    const inspect=async label=>{
      await page.evaluate(async()=>{
        await document.fonts.ready;
        await Promise.all([...document.images].map(img=>{img.loading="eager";return img.decode().catch(()=>{})}));
      });
      await page.waitForTimeout(200);
      const data=await page.evaluate(()=>({
        overflow:document.documentElement.scrollWidth-innerWidth,
        text:[...document.querySelectorAll("h1,h2,h3,p,summary,dt,dd,strong,a")].filter(e=>
          e.clientWidth>0 && e.scrollWidth>e.clientWidth+2 && getComputedStyle(e).textOverflow!=="ellipsis"
        ).map(e=>e.tagName+"."+e.className),
        broken:[...document.images].filter(i=>!i.naturalWidth && i.getBoundingClientRect().width).length,
        main:document.querySelectorAll("main").length,
        h1:document.querySelectorAll("h1").length
      }));
      assert.equal(data.main,1,label);
      assert.equal(data.h1,1,label);
      assert.equal(await page.locator("html").getAttribute("lang"),"zh-Hant-TW");
      if(label!=="missing"){
        const expected="https://football-competition-guide-tw.jimmy484002.chatgpt.site"+new URL(page.url()).pathname;
        assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"),expected,label);
        assert.equal(await page.locator('meta[property="og:url"]').getAttribute("content"),expected,label);
        assert.ok(await page.locator('meta[property="og:title"]').getAttribute("content"));
        assert.ok(await page.locator('meta[name="description"]').getAttribute("content"));
        assert.ok(await page.title());
        assert.equal(await page.locator('nav[aria-label="主要分頁"]').count(),1);
        assert.equal(await page.locator("img:not([alt])").count(),0);
      }
      report.push({width,label,...data});
      console.log(width,label,JSON.stringify(data));
      if(["matches","detail","news","home"].includes(label))
        await page.screenshot({path:".test-results/"+width+"-"+label+".png"});
    };
    await open("/");
    await page.locator(".home-digest li a").filter({hasText:"Player A"}).waitFor();
    await inspect("home");
    await page.locator('nav a[href="/matches"]').click();
    await page.locator(".competition-card").first().waitFor();
    await inspect("matches");
    await page.locator('a[href="/matches/premier-league"]').first().click();
    await page.getByText("合成藍隊",{exact:true}).waitFor();
    await inspect("detail");
    await open("/matches/laliga");
    await page.getByText("尚未同步",{exact:true}).waitFor();
    await inspect("empty");
    await page.locator('nav a[href="/transfer-news"]').click();
    await page.locator(".news-card h2 a").waitFor();
    const search=page.getByRole("searchbox");
    await search.fill("no-such-player");
    await search.press("Enter");
    await page.getByText("沒有符合條件的新聞").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("q"),"no-such-player");
    await inspect("filtered-empty");
    await search.fill("player a");
    await page.getByRole("combobox",{name:"分類",exact:true}).selectOption("transfer");
    await page.getByRole("button",{name:"搜尋"}).click();
    await page.locator(".news-card h2 a").waitFor();
    const filtered=page.url();
    await page.locator(".news-card h2 a").click();
    await page.locator(".news-detail").waitFor();
    await inspect("news");
    await page.goBack();
    await page.waitForURL(filtered);
    assert.equal(await search.inputValue(),"player a");
    await page.getByText("清除篩選").click();
    await page.waitForURL(origin+"/transfer-news#latest-news");
    await page.locator(".news-card h2 a").click();
    await page.locator(".news-back").click();
    await page.locator(".news-card").waitFor();
    await inspect("list");
    await page.locator(".news-card h2 a").evaluate(link => {
      link.textContent="合成長標題"+"LongTitle".repeat(25);
    });
    await inspect("long-title");
    await page.locator("nav summary").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(()=>document.activeElement.getAttribute("href")),"/leagues");
    await page.keyboard.press("Enter");
    await page.waitForURL(origin+"/leagues");
    await inspect("leagues");
    await page.locator('nav a[href="/about"]').click();
    await page.waitForURL(origin+"/about");
    await inspect("about");
    await open("/matches/bogus",404);
    await inspect("missing");
    console.log("blocked",Array.from(external),"errors",errors);
    assert.deepEqual(errors,[]);
    assert.equal(external.size,0);
    await context.close();
  }
  await app.db.prepare("DELETE FROM pipeline_leases WHERE lease_name='news-grant:433'").run();
  // Fault injection on a disposable local D1 only.
  await app.db.prepare("ALTER TABLE fixtures RENAME TO offline_fixtures").run();
  for(const [width,height] of widths){
    const page=await browser.newPage({viewport:{width,height}});
    await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await page.goto(origin+"/");
    await page.getByText("目前尚無已發布內容").waitFor();
    assert.equal(await page.locator(".home-digest li").count(),0);
    await page.goto(origin+"/transfer-news");
    await page.getByText("新聞正在整理中").waitFor();
    await page.goto(origin+"/matches/premier-league");
    await page.getByText("賽程資料暫時無法載入").waitFor();
    await page.close();
  }
  const res=await fetch(origin+"/api/matches?competition=premier-league");
  assert.equal(res.status,503);
  assert.match(res.headers.get("cache-control"),/no-store/);
  assert.deepEqual(report.filter(r=>r.overflow>0||r.text.length||r.broken),[]);
  console.log("browser passed",report.length,"+",widths.length*3,"empty/degraded");
} finally {
  await writeFile(".test-results/browser.json",JSON.stringify(report,null,2));
  await browser?.close();
  await app.close();
}
