import { test as base, expect, type Page } from "@playwright/test";
import { TestApiClient } from "./fixtures";

const test = base.extend<{ workspace: { api: TestApiClient; id: string; slug: string; issueId: string; issueTitle: string; projectTitle: string } }>({
  workspace: async ({ page }, use) => {
    const api = new TestApiClient();
    const run = crypto.randomUUID();
    const slug = `e2e-review-${run}`;
    let userId: string | undefined;
    let workspaceId: string | undefined;
    try {
      const auth = await api.loginNewReviewAccount(`e2e-review-${run}@multica.ai`, "Usability Acceptance User");
      userId = auth.user.id;
      expect(await api.getWorkspaces()).toEqual([]);
      const workspace = await api.createReviewWorkspace("Isolated Web Usability", slug);
      workspaceId = workspace.id;
      expect(workspace.slug).toBe(slug);
      await api.markUserOnboarded();
      const projectTitle = `Usability project ${run}`;
      const project = await api.createProject(projectTitle);
      const issueTitle = `Usability acceptance task ${run}`;
      const issue = await api.createIssue(issueTitle, { project_id: project.id });
      expect(issue.id).toEqual(expect.any(String));
      await page.addInitScript((token) => {
        localStorage.setItem("multica_token", token!);
        localStorage.setItem("multica:chat:isOpen", "false");
      }, api.getToken());
      await use({ api, id: workspace.id, slug, issueId: issue.id, issueTitle, projectTitle });
    } finally {
      const errors: unknown[] = [];
      const attempt = async (action: () => Promise<unknown>) => {
        try { await action(); } catch (error) { errors.push(error); }
      };
      await attempt(() => page.close());
      if (workspaceId) await attempt(() => api.cleanupReviewWorkspace());
      if (userId) {
        const createdUserId = userId;
        await attempt(() => api.deleteIsolatedReviewAccount(createdUserId));
      }
      if (errors.length) throw new AggregateError(errors, "Isolated usability cleanup failed");
    }
  },
});

test.beforeEach(() => {
  test.skip(process.env.MULTICA_RUN_REVIEW_ACCEPTANCE !== "1", "Requires explicit isolated deployed-data authorization");
});

async function expectNoPageOverflow(page: Page) {
  const size = await page.evaluate(() => ({ width: window.innerWidth, documentWidth: document.documentElement.scrollWidth }));
  expect(size.documentWidth, "The document must not scroll horizontally").toBeLessThanOrEqual(size.width + 1);
}

test("only Feishu DingTalk and WeCom messaging are enabled for configuration",async({page,workspace},testInfo)=>{
 const headers={Authorization:`Bearer ${workspace.api.getToken()}`,"X-Workspace-ID":workspace.id};
 const capabilities:unknown[]=[];
 for(const channel of ["lark","dingtalk","wecom"]){
  const response=await page.request.get(`${process.env.NEXT_PUBLIC_API_URL}/api/workspaces/${workspace.id}/${channel}/installations`,{headers});
  expect(response.ok()).toBe(true);const data=await response.json();expect(data.configured).toBe(true);expect(data.install_supported).toBe(true);expect(data.installations).toEqual([]);capabilities.push({channel,configured:data.configured,installSupported:data.install_supported,installed:0});
 }
 for(const [channel,path] of [["slack","install/byo"],["telegram","install"]]){
  const response=await page.request.post(`${process.env.NEXT_PUBLIC_API_URL}/api/workspaces/${workspace.id}/${channel}/${path}`,{headers,data:{}});
  expect(response.status()).toBe(403);expect((await response.json()).code).toBe("channel_disabled");
 }
 const requested:string[]=[];page.on("request",r=>{const p=new URL(r.url()).pathname;if(p.includes("/slack/")||p.includes("/telegram/"))requested.push(p)});
 for(const query of ["tab=channels","tab=slack","tab=telegram","tab=channels&integration=slack","tab=integrations&integration=telegram"]){
  await page.goto(`/${workspace.slug}/settings?${query}`,{waitUntil:"domcontentloaded"});
  const links=page.locator('a[href*="tab=channels"][href*="integration="]');await expect(links).toHaveCount(3);
  expect((await links.evaluateAll(items=>items.map(e=>new URL((e as HTMLAnchorElement).href).searchParams.get("integration")))).sort()).toEqual(["dingtalk","lark","wecom"]);
  await expect(page.getByRole("link",{name:/Slack|Telegram/})).toHaveCount(0);
 }
 const runtime=await workspace.api.seedRuntime("Messaging configuration acceptance");
 const created=await page.request.post(`${process.env.NEXT_PUBLIC_API_URL}/api/agents`,{headers,data:{name:"Messaging acceptance agent",runtime_id:runtime,visibility:"private"}});expect(created.ok()).toBe(true);const agent=await created.json();
 await page.goto(`/${workspace.slug}/agents/${agent.id}?view=integrations`,{waitUntil:"domcontentloaded"});
 await expect(page.getByRole("button",{name:"Bind to Feishu",exact:true})).toBeVisible();
 for(const name of ["Connect DingTalk","Connect WeCom"])await expect(page.getByRole("button",{name,exact:true})).toBeVisible();
 await expect(page.getByRole("button",{name:/Connect Slack|Connect Telegram/})).toHaveCount(0);
 for(const [name,title,labels] of [["Connect DingTalk","Connect a DingTalk bot",["AppKey (client id)","AppSecret (client secret)"]],["Connect WeCom","Connect a WeCom smart bot",["Bot ID","Long-connection secret"]]] as const){
  await page.getByRole("button",{name,exact:true}).click();const dialog=page.getByRole("dialog",{name:title,exact:true});await expect(dialog).toBeVisible();
  for(const label of labels)await expect(dialog.getByLabel(label,{exact:true})).toBeVisible();
  await expect(dialog.getByRole("button",{name:"Connect",exact:true})).toBeDisabled();await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
 }
 expect(requested).toEqual([]);
 await page.screenshot({path:testInfo.outputPath("three-messaging-channels.png"),fullPage:true,animations:"disabled"});
 await testInfo.attach("three-channel-capabilities",{body:JSON.stringify({capabilities,retiredChannelRequests:requested,robotCredentialsSubmitted:false,modelCalls:0},null,2),contentType:"application/json"});
});

test("real component materials are layered in both modes and excluded from settings",async({page,workspace},testInfo)=>{
 const samples:unknown[]=[];
 const skillResponse=await page.request.post(`${process.env.NEXT_PUBLIC_API_URL}/api/skills`,{headers:{Authorization:`Bearer ${workspace.api.getToken()}`,"X-Workspace-ID":workspace.id},data:{name:"Material acceptance skill",description:"Dedicated material verification",content:"# Material verification\nRender-only acceptance skill."}});
 expect(skillResponse.ok()).toBe(true);
 for(const mode of ["Light","Dark"]){
  await page.goto(`/${workspace.slug}/issues`,{waitUntil:"domcontentloaded"});
  await page.getByRole("button",{name:"Theme",exact:true}).click();await page.getByRole("menuitem",{name:mode,exact:true}).click();
  await expect(page.locator("main")).toHaveAttribute("data-product-material","issues");
  const view=page.getByRole("button",{name:/^(Board|List|Table|Swimlane)$/}).first();await view.click();await page.getByRole("menuitemradio",{name:"List",exact:true}).click();
  const row=page.locator('[data-slot="issue-list-row"]').filter({hasText:workspace.issueTitle});await expect(row).toBeVisible();
  const reading=await row.evaluate(element=>{const root=getComputedStyle(document.documentElement),s=getComputedStyle(element),header=element.closest('[data-material-part="list-group"]')!.querySelector('[data-material-part="group-header"]')!,toolbar=document.querySelector('[data-material-part="toolbar"]')!;return {row:s.backgroundColor,shadow:s.boxShadow,height:element.getBoundingClientRect().height,groupHeader:getComputedStyle(header).backgroundColor,toolbar:getComputedStyle(toolbar).backgroundColor,surface:root.getPropertyValue("--surface").trim(),header:root.getPropertyValue("--table-header").trim()}});
  const surface=mode==="Light"?"rgb(243, 245, 240)":"rgb(32, 43, 55)";
  expect(reading.row).toBe(surface);expect(reading.toolbar).toBe(surface);expect(reading.groupHeader).toBe(mode==="Light"?"rgb(233, 238, 234)":"rgb(29, 39, 51)");expect(reading.shadow).not.toBe("none");expect(reading.height).toBe(44);
  await row.hover();await row.locator('input[type="checkbox"]').check();await expect(row).toHaveAttribute("data-material-selected","true");
  await expect.poll(()=>row.evaluate(e=>getComputedStyle(e).backgroundColor)).toBe(mode==="Light"?"rgb(221, 230, 236)":"rgb(40, 59, 81)");
  const selected=await row.evaluate(e=>({background:getComputedStyle(e).backgroundColor,shadow:getComputedStyle(e).boxShadow}));expect(selected.background).not.toBe(reading.row);expect(selected.shadow).toContain("inset");
  await page.screenshot({path:testInfo.outputPath(`component-material-${mode.toLowerCase()}.png`),fullPage:true,animations:"disabled"});await testInfo.attach(`component-material-${mode}`,{path:testInfo.outputPath(`component-material-${mode.toLowerCase()}.png`),contentType:"image/png"});
  await row.locator('input[type="checkbox"]').uncheck();
  await page.getByRole("button",{name:"List",exact:true}).click();await page.getByRole("menuitemradio",{name:"Table",exact:true}).click();
  const tableRow=page.locator('[data-material-part="table-row"]').filter({hasText:workspace.issueTitle});await expect(tableRow).toBeVisible();
  await page.locator('main [data-page-header]').first().hover();await expect(tableRow).toHaveCSS("background-color",surface);
  const tableColors=await tableRow.evaluate(e=>({row:getComputedStyle(e).backgroundColor,cells:[...e.querySelectorAll("td")].map(td=>getComputedStyle(td).backgroundColor),sticky:getComputedStyle(e.closest("table")!.querySelector("thead")!).backgroundColor}));
  expect(tableColors.row).toBe(surface);for(const color of tableColors.cells)expect(color).toBe(surface);expect(tableColors.sticky).toBe(reading.groupHeader);
  await tableRow.locator('input[type="checkbox"]').check();await expect(tableRow).toHaveAttribute("data-material-selected","true");
  await expect.poll(()=>tableRow.evaluate(e=>getComputedStyle(e).backgroundColor)).toBe(selected.background);
  const selectedCells=await tableRow.locator('td').evaluateAll(elements=>elements.map(e=>getComputedStyle(e).backgroundColor));for(const color of selectedCells)expect(color).toBe(selected.background);
  await tableRow.locator('input[type="checkbox"]').uncheck();
  await page.getByRole("button",{name:"Table",exact:true}).click();await page.getByRole("menuitemradio",{name:"Board",exact:true}).click();
  const boardCard=page.locator('[data-material-part="card"]').filter({hasText:workspace.issueTitle}).first();await expect(boardCard).toBeVisible();expect(await boardCard.evaluate(e=>getComputedStyle(e).boxShadow)).not.toBe("none");
  await page.goto(`/${workspace.slug}/skills`,{waitUntil:"domcontentloaded"});await page.getByRole("button",{name:"Card view",exact:true}).click();
  const skillCard=page.locator('[data-material-part="card"]').filter({hasText:"Material acceptance skill"});await expect(skillCard).toBeVisible();
  await skillCard.hover();await skillCard.getByRole("link",{name:"Material acceptance skill",exact:true}).focus();
  await expect.poll(()=>skillCard.evaluate(e=>{const probe=document.createElement("span");probe.style.color="var(--brand)";e.append(probe);const expected=getComputedStyle(probe).color;probe.remove();return getComputedStyle(e).borderTopColor===expected})).toBe(true);
  await skillCard.getByRole("checkbox",{name:"Material acceptance skill",exact:true}).check();await expect(skillCard).toHaveAttribute("data-material-selected","true");
  await expect.poll(()=>skillCard.evaluate(e=>getComputedStyle(e).backgroundColor)).toBe(selected.background);
  samples.push({mode,reading,selected,tableColors,selectedCells,boardCardVisible:true,skillCardFocusVerified:true});
 }
 await page.goto(`/${workspace.slug}/projects`,{waitUntil:"domcontentloaded"});await expect(page.locator("main")).toHaveAttribute("data-product-material","projects");
 await page.getByRole("button",{name:/^(Table|Cards)$/}).click();await page.getByRole("menuitemradio",{name:"Cards",exact:true}).click();
 const card=page.locator('[data-material-part="card"]').filter({hasText:workspace.projectTitle}).first();await expect(card).toBeVisible();expect(await card.evaluate(e=>getComputedStyle(e).boxShadow)).not.toBe("none");
 await page.goto(`/${workspace.slug}/settings`,{waitUntil:"domcontentloaded"});await expect(page.getByRole("searchbox",{name:"Search settings",exact:true})).toBeVisible();await expect(page.locator("main")).not.toHaveAttribute("data-product-material");
 await testInfo.attach("component-material-surfaces",{body:JSON.stringify(samples,null,2),contentType:"application/json"});await expectNoPageOverflow(page);
});

test("all entity content gutters and collection controls stay aligned across viewport widths",async({page,workspace},testInfo)=>{
 const headers={Authorization:`Bearer ${workspace.api.getToken()}`,"X-Workspace-ID":workspace.id};
 const create=async(path:string,data:unknown)=>{const response=await page.request.post(`${process.env.NEXT_PUBLIC_API_URL}/api/${path}`,{headers,data});expect(response.ok()).toBe(true);return response.json()};
 const runtime=await workspace.api.seedRuntime("Gutter acceptance machine");
 const agent=await create("agents",{name:"Gutter acceptance agent",runtime_id:runtime,visibility:"private"});
 const skill=await create("skills",{name:"Gutter acceptance skill",content:"# Reading width\nLayout verification only."});
 const squad=await create("squads",{name:"Gutter acceptance squad",leader_id:agent.id});
 const autopilot=await create("autopilots",{title:"Gutter acceptance autopilot",assignee_id:agent.id,execution_mode:"create_issue"});
 const readings:unknown[]=[];
 for(const width of [1920,1440,669]){
  await page.setViewportSize({width,height:1000});
  for(const route of [`runtimes/${runtime}`,`agents/${agent.id}`,`skills/${skill.id}`,`squads/${squad.id}`,`autopilots/${autopilot.id}`,`issues/${workspace.issueId}`,"agents/new",`agents/new/manual?runtime=${runtime}`]){
   await page.goto(`/${workspace.slug}/${route}`,{waitUntil:"domcontentloaded"});
   const content=page.locator('[data-page-content]').first();await expect(content).toBeVisible();
   await expect(content).toHaveCSS("padding-left","16px");await expect(content).toHaveCSS("padding-right","16px");
   const geometry=await content.evaluate(e=>{const r=e.getBoundingClientRect(),p=e.parentElement!;return {offset:r.left-p.getBoundingClientRect().left,width:r.width,parentWidth:p.clientWidth,maxWidth:getComputedStyle(e).maxWidth}});
   expect(Math.abs(geometry.offset)).toBeLessThanOrEqual(1);expect(Math.abs(geometry.width-geometry.parentWidth)).toBeLessThanOrEqual(1);readings.push({width,route,geometry});await expectNoPageOverflow(page);
  }
  for(const route of ["projects","skills","agents","squads","autopilots"]){
   await page.goto(`/${workspace.slug}/${route}`,{waitUntil:"domcontentloaded"});
   if(route==="skills")await page.getByRole("button",{name:"List view",exact:true}).click();
   const rowLabel=({projects:workspace.projectTitle,skills:skill.name,agents:agent.name,squads:squad.name,autopilots:autopilot.title} as Record<string,string>)[route];
   const row=page.locator('main [data-material-part="row"]').filter({hasText:rowLabel}).first();await expect(row).toBeVisible();
   const edge=await row.evaluate(e=>{const cell=[...e.children].find(c=>c.getAttribute("aria-hidden")!=="true"&&c.getBoundingClientRect().width>0&&getComputedStyle(c).display!=="none")!;return cell.getBoundingClientRect().left+parseFloat(getComputedStyle(cell).paddingLeft)-e.closest('main')!.getBoundingClientRect().left});
   expect(edge,`${route} ${width}px first control`).toBeCloseTo(16,0);readings.push({width,route,edge});await expectNoPageOverflow(page);
  }
 }
 await page.setViewportSize({width:1920,height:1080});
 await page.goto(`/${workspace.slug}/settings`,{waitUntil:"domcontentloaded"});await expect(page.getByRole("searchbox",{name:"Search settings",exact:true})).toBeVisible();
 await testInfo.attach("all-content-gutters",{body:JSON.stringify(readings,null,2),contentType:"application/json"});
});

test("machine and agent details keep a standalone shared breadcrumb header",async({page,workspace},testInfo)=>{
 const runtimeId=await workspace.api.seedRuntime("Header acceptance machine");
 const agentResponse=await page.request.post(`${process.env.NEXT_PUBLIC_API_URL}/api/agents`,{headers:{Authorization:`Bearer ${workspace.api.getToken()}`,"X-Workspace-ID":workspace.id},data:{name:"Detail header acceptance agent",runtime_id:runtimeId,description:"Dedicated layout verification",visibility:"private"}});
 expect(agentResponse.ok()).toBe(true);const agent=await agentResponse.json();
 const samples:unknown[]=[];
 for(const width of [1440,1920,669]){
  await page.setViewportSize({width,height:1000});
  for(const destination of [{path:`runtimes/${runtimeId}`,parent:"runtimes"},{path:`agents/${agent.id}`,parent:"agents"},{path:"runtimes/qoder",parent:"runtimes"}]){
   await page.goto(`/${workspace.slug}/${destination.path}`,{waitUntil:"domcontentloaded"});
   const summary=page.locator('main [data-detail-summary]');
   if(destination.path!=="runtimes/qoder")await expect(summary.locator("h1")).toBeVisible();
   else await expect(page.getByText("Server setup is required: configure MULTICA_VCS_SECRET_KEY.",{exact:true})).toBeVisible();
   const header=page.locator('main [data-page-header]').first();await expect(header).toBeVisible();
   const geometry=await header.evaluate(element=>{const r=element.getBoundingClientRect(),m=element.closest("main")!.getBoundingClientRect(),s=getComputedStyle(element),leaf=element.querySelector('.text-foreground');return {height:r.height,left:s.paddingLeft,right:s.paddingRight,offset:r.left-m.left,width:r.width,mainWidth:m.width,font:leaf?getComputedStyle(leaf).fontSize:null,hasSummary:!!element.querySelector('[data-detail-summary]'),hasHeading:!!element.querySelector('h1')}});
   expect(geometry.height).toBe(48);expect(geometry.left).toBe("16px");expect(geometry.right).toBe("16px");expect(geometry.offset).toBeLessThanOrEqual(1);expect(Math.abs(geometry.width-geometry.mainWidth)).toBeLessThanOrEqual(1);expect(geometry.font).toBe("15px");expect(geometry.hasSummary).toBe(false);expect(geometry.hasHeading).toBe(false);
   let contentGeometry;
   if(destination.path!=="runtimes/qoder"){
    await expect(summary.locator('h1')).toBeVisible();
    const band=await summary.locator(':scope > div').first().evaluate(e=>{const r=e.getBoundingClientRect(),m=e.closest('main')!.getBoundingClientRect(),s=getComputedStyle(e);return {offset:r.left-m.left,width:r.width,mainWidth:m.width,left:s.paddingLeft,right:s.paddingRight}});
    expect(band.offset).toBeLessThanOrEqual(1);expect(Math.abs(band.width-band.mainWidth)).toBeLessThanOrEqual(1);expect(band.left).toBe('16px');expect(band.right).toBe('16px');
    const content=page.locator('main [data-page-content]').first();await expect(content).toBeVisible();
    contentGeometry=await content.evaluate(e=>{const r=e.getBoundingClientRect(),parent=e.parentElement!,p=parent.getBoundingClientRect(),s=getComputedStyle(e);return {offset:r.left-p.left,width:r.width,parentWidth:parent.clientWidth,left:s.paddingLeft,right:s.paddingRight}});
    expect(contentGeometry.offset).toBeLessThanOrEqual(1);expect(Math.abs(contentGeometry.width-contentGeometry.parentWidth)).toBeLessThanOrEqual(1);expect(contentGeometry.left).toBe('16px');expect(contentGeometry.right).toBe('16px');
   }
   await expectNoPageOverflow(page);samples.push({width,path:destination.path,geometry,contentGeometry,state:destination.path==="runtimes/qoder"?"unavailable":"loaded"});
   if(width===1440){const screenshot=testInfo.outputPath(`detail-${destination.parent}-${destination.path.includes("qoder")?"cloud":destination.parent==="agents"?"agent":"machine"}.png`);await page.screenshot({path:screenshot,fullPage:true,animations:"disabled"});await testInfo.attach(`detail-${destination.path}`,{path:screenshot,contentType:"image/png"});}
   await header.locator(`a[href="/${workspace.slug}/${destination.parent}"]`).click();await expect(page).toHaveURL(new RegExp(`/${workspace.slug}/${destination.parent}$`));
  }
 }
 await testInfo.attach("detail-header-geometry",{body:JSON.stringify(samples,null,2),contentType:"application/json"});
});

test("non-settings pages share header geometry and full-width content gutters",async({page,workspace},testInfo)=>{
 const samples:unknown[]=[];
 await page.goto(`/${workspace.slug}/skills`,{waitUntil:"domcontentloaded"});
 const token=await page.evaluate(()=>localStorage.getItem("multica_token"));
 const skill=await page.request.post(`${process.env.NEXT_PUBLIC_API_URL}/api/skills`,{headers:{Authorization:`Bearer ${token}`,"X-Workspace-ID":workspace.id},data:{name:"Page alignment skill",description:"Dedicated layout acceptance",content:"# Layout acceptance\nSample skill for rendering only."}});
 expect(skill.ok()).toBe(true);
 for(const width of [1440,1920]){
  await page.setViewportSize({width,height:1080});
  for(const route of ["issues","my-issues","projects","agents","skills","squads","autopilots","runtimes","usage","inbox","chat"]){
   await page.goto(`/${workspace.slug}/${route}`,{waitUntil:"domcontentloaded"});
   const header=page.locator("main [data-page-header]").first();await expect(header).toBeVisible();
   const reading=await header.evaluate(element=>{const rect=element.getBoundingClientRect(),main=element.closest("main")!.getBoundingClientRect(),style=getComputedStyle(element),h=element.querySelector("h1");return {height:rect.height,leftPadding:style.paddingLeft,rightPadding:style.paddingRight,offset:rect.left-main.left,width:rect.width,titleSize:h?getComputedStyle(h).fontSize:null}});
   expect(reading.height,`${route} header`).toBe(48);expect(reading.leftPadding).toBe("16px");expect(reading.rightPadding).toBe("16px");expect(reading.offset).toBeLessThanOrEqual(1);
   if(reading.titleSize)expect(reading.titleSize).toBe("15px");
   if(route==="skills"){
    await page.getByRole("button",{name:"Card view",exact:true}).click();await expect(page.getByRole("link",{name:"Page alignment skill",exact:true})).toBeVisible();
   }
   const content=page.locator("main [data-page-content]").first();
   if(["runtimes","usage","skills"].includes(route)){
    await expect(content).toBeVisible();const gutter=await content.evaluate(element=>{const r=element.getBoundingClientRect(),main=element.closest("main")!.getBoundingClientRect(),s=getComputedStyle(element);return {left:s.paddingLeft,right:s.paddingRight,offset:r.left-main.left,width:r.width,mainWidth:main.width}});
    expect(gutter.left).toBe("16px");expect(gutter.right).toBe("16px");expect(gutter.offset).toBeLessThanOrEqual(1);expect(Math.abs(gutter.width-gutter.mainWidth)).toBeLessThanOrEqual(1);samples.push({width,route,gutter});
   }
   samples.push({width,route,header:reading});await expectNoPageOverflow(page);
  }
 }
 await testInfo.attach("page-header-gutters",{body:JSON.stringify(samples,null,2),contentType:"application/json"});
});

test("loading frames hold together for fast navigation and remain available for slow responses",async({page,workspace},testInfo)=>{
 await page.setViewportSize({width:1440,height:900});
 for(const reducedMotion of ["no-preference","reduce"] as const){
  await page.emulateMedia({reducedMotion});let release!:()=>void;
  await page.route("**/api/skills",async route=>{await new Promise<void>(resolve=>{release=resolve});await route.fulfill({status:200,contentType:"application/json",body:"[]"})});
  await page.goto(`/${workspace.slug}/skills`);
  const group=page.locator('.loading-placeholder[role="table"]');await group.waitFor({state:"attached"});
  const state=await group.evaluate(element=>{
   const animations=[element,...element.querySelectorAll('[data-slot="skeleton"]')].flatMap(e=>e.getAnimations());for(const animation of animations){animation.pause();animation.currentTime=100}
   const hidden={group:getComputedStyle(element).visibility,children:[...element.querySelectorAll('[data-slot="skeleton"]')].map(e=>getComputedStyle(e).visibility)};
   for(const animation of animations)animation.currentTime=250;
   return {hidden,shown:getComputedStyle(element).visibility,animation:getComputedStyle(element).animationName};
  });
  expect(state.hidden.group).toBe("hidden");for(const visibility of state.hidden.children)expect(visibility).toBe("hidden");expect(state.shown).toBe("visible");expect(state.animation).toBe("skeleton-hold");
  release();await expect(page.getByText("No skills yet",{exact:true})).toBeVisible();await expect(group).toHaveCount(0);await page.unroute("**/api/skills");
  await testInfo.attach(`loading-${reducedMotion}`,{body:JSON.stringify(state,null,2),contentType:"application/json"});
 }
});

test("workspace menu links reach usable pages and record first/repeat navigation samples", async ({ page, workspace }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const samples: { menu: string; visit: number; clickToReadyMs: number; apiRequests: number }[] = [];
  const destinations = [
    { menu: "Inbox", path: "inbox", ready: () => page.getByText("No notifications", { exact: true }) },
    { menu: "Issues", path: "issues", ready: () => page.getByText(workspace.issueTitle, { exact: true }).first() },
    { menu: "Projects", path: "projects", ready: () => page.getByText(workspace.projectTitle, { exact: true }).first() },
    { menu: "Agents", path: "agents", ready: () => page.getByText("No agents yet", { exact: true }) },
    { menu: "Skills", path: "skills", ready: () => page.getByText("No skills yet", { exact: true }) },
    { menu: "Settings", path: "settings", ready: () => page.getByRole("searchbox", { name: "Search settings", exact: true }) },
  ];
  await page.goto(`/${workspace.slug}/issues`);
  await expect(page.getByText(workspace.issueTitle, { exact: true }).first()).toBeVisible();
  for (let visit = 1; visit <= 2; visit++) {
    for (const destination of destinations) {
      let apiRequests = 0;
      const count = (request: { url(): string }) => {
        if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests++;
      };
      page.on("request", count);
      const start = performance.now();
      await page.evaluate(()=>{
        const state={active:true,frames:0,skeletonFrames:0};Object.assign(window,{__navFrames:state});
        const sample=()=>{if(!state.active)return;state.frames++;const elements=document.querySelectorAll('[data-slot="sidebar-inset"] [data-slot="skeleton"]');if([...elements].some(e=>{const s=getComputedStyle(e);return e.getBoundingClientRect().height>0&&s.visibility!=="hidden"&&s.display!=="none"&&Number(s.opacity)>0}))state.skeletonFrames++;requestAnimationFrame(sample)};requestAnimationFrame(sample);
      });
      try {
        const link = page.locator(`a[data-sidebar="menu-button"][href="/${workspace.slug}/${destination.path}"]`);
        await expect(link).toBeVisible();
        await link.click();
        await expect(page).toHaveURL(new RegExp(`/${workspace.slug}/${destination.path}(?:\\?|$)`));
        await expect(destination.ready()).toBeVisible();
        await expectNoPageOverflow(page);
        const frames=await page.evaluate(()=>{const state=(window as unknown as {__navFrames:{active:boolean;frames:number;skeletonFrames:number}}).__navFrames;state.active=false;return state});
        expect(frames.skeletonFrames,`${destination.menu}: visible placeholder frames`).toBe(0);
        samples.push({ menu: destination.menu, visit, clickToReadyMs: Math.round(performance.now() - start), apiRequests,...frames });
      } finally {
        page.off("request", count);
      }
    }
    let apiRequests = 0;
    const count = (request: { url(): string }) => {
      if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests++;
    };
    page.on("request", count);
    const start = performance.now();
    try {
      await page.getByRole("link", { name: "Workflows", exact: true }).click();
      await expect(page).toHaveURL(/tab=workflows/);
      await expect(page.getByRole("heading", { name: "Workflows", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "New workflow", exact: true })).toBeEnabled();
      samples.push({ menu: "Workflows", visit, clickToReadyMs: Math.round(performance.now() - start), apiRequests });
    } finally {
      page.off("request", count);
    }
  }
  expect(errors).toEqual([]);
  await testInfo.attach("workspace-navigation-samples", { body: JSON.stringify({ viewport: "1440x900", samples, limitation: "One isolated project, two visits per page; not a production P90 or full-menu benchmark." }, null, 2), contentType: "application/json" });
});

test("theme switches persist across reload and system changes while refresh reports no status changes", async ({page,workspace},testInfo)=>{
 await page.setViewportSize({width:1440,height:1000});
 await page.goto(`/${workspace.slug}/runtimes`);
 const backgrounds:string[]=[];
 for(const [label,value] of [["Dark","dark"],["Light","light"],["System","system"]]){
  await page.getByRole("button",{name:"Theme",exact:true}).click();
  await page.getByRole("menuitem",{name:label,exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem("theme"))).toBe(value);
  if(value!=="system"){
   await expect(page.locator("html")).toHaveClass(new RegExp(value));
   backgrounds.push(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue("--page-canvas").trim()));
   const screenshot=testInfo.outputPath(`runtime-${value}.png`);await page.screenshot({path:screenshot,fullPage:true});
   await testInfo.attach(`runtime-${value}`,{path:screenshot,contentType:"image/png"});
   await page.reload();await expect(page.locator("html")).toHaveClass(new RegExp(value));
  }
 }
 expect(backgrounds[0]).not.toBe(backgrounds[1]);
 await page.emulateMedia({colorScheme:"dark"});await expect(page.locator("html")).toHaveClass(/dark/);
 await page.emulateMedia({colorScheme:"light"});await expect(page.locator("html")).toHaveClass(/light/);
 await page.getByRole("button",{name:"Refresh connection status",exact:true}).click();
 await expect(page.getByRole("status").filter({hasText:"No connection status changes"})).toBeVisible();
 await expectNoPageOverflow(page);
});

test("all three color schemes persist independently across light, dark and system modes",async({page,workspace},testInfo)=>{
 await page.setViewportSize({width:1440,height:1000});await page.goto(`/${workspace.slug}/issues`);
 await expect(page.getByText(workspace.issueTitle,{exact:true}).first()).toBeVisible();
 const colors:string[]=[];
 for(const [name,palette] of [["Obsidian Ice Blue","aurora"],["Misty Violet","nebula"],["Ocean Jade","jade"]]){
  await page.getByRole("button",{name:"Color scheme",exact:true}).click();await page.getByRole("menuitem",{name,exact:true}).click();
  await expect(page.locator("html")).toHaveAttribute("data-palette",palette);
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem("multica:appearance:palette"))).toBe(palette);
  for(const mode of ["Light","Dark"]){
   await page.getByRole("button",{name:"Theme",exact:true}).click();await page.getByRole("menuitem",{name:mode,exact:true}).click();
   await expect(page.locator("html")).toHaveClass(new RegExp(mode.toLowerCase()));await expect(page.locator("html")).toHaveAttribute("data-palette",palette);
   const appearance=await page.evaluate(()=>{const root=getComputedStyle(document.documentElement),side=document.querySelector('[data-slot="sidebar-inner"]')!;return {brand:root.getPropertyValue("--brand").trim(),canvas:root.getPropertyValue("--page-canvas").trim(),sidebar:getComputedStyle(side).backgroundColor,sidebarText:getComputedStyle(side).getPropertyValue("--muted-foreground").trim(),theme:localStorage.getItem("theme")}});
   expect(appearance.theme).toBe(mode.toLowerCase());colors.push(appearance.brand);await expectNoPageOverflow(page);
   expect(appearance.canvas).toBe(mode==="Light"?"#edf0ed":"#19212b");
   expect(appearance.sidebar).toBe(mode==="Light"?"rgb(229, 232, 230)":"rgb(18, 24, 32)");
   expect(appearance.sidebarText).toBe(mode==="Light"?"#53645d":"#a5b1c0");
   const readability=await page.evaluate(()=>{
    const root=getComputedStyle(document.documentElement),body=getComputedStyle(document.body);
    const paint=document.createElement("span");document.body.append(paint);
    const color=(token:string)=>{paint.style.color=`var(${token})`;return getComputedStyle(paint).color};
    const luminance=(value:string)=>{const v=value.match(/[\d.]+/g)!.slice(0,3).map(Number).map(n=>{const x=n/255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4});return v[0]!*.2126+v[1]!*.7152+v[2]!*.0722};
    const ratio=(a:string,b:string)=>{const x=luminance(color(a)),y=luminance(color(b));return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
    const contrasts=["--page-canvas","--surface","--surface-hover","--surface-selected","--surface-raised"].map(surface=>({surface,body:ratio("--foreground",surface),secondary:ratio("--muted-foreground",surface)}));
    paint.remove();return {font:body.fontFamily,size:body.fontSize,line:body.lineHeight,smoothing:root.getPropertyValue("-webkit-font-smoothing"),micro:root.getPropertyValue("--text-micro").trim(),surface:root.getPropertyValue("--surface").trim(),raised:root.getPropertyValue("--surface-raised").trim(),contrasts};
   });
   expect(readability.size).toBe("15px");expect(readability.line).toBe("24px");expect(readability.smoothing).toBe("auto");expect(readability.micro).toBe("12px");expect(readability.font).not.toMatch(/Inter/);
   expect(readability.surface).toBe(mode==="Light"?"#f3f5f0":"#202b37");expect(readability.raised).toBe(mode==="Light"?"#f5f6f2":"#2a3644");
   for(const contrast of readability.contrasts){expect(contrast.body).toBeGreaterThanOrEqual(4.5);expect(contrast.secondary).toBeGreaterThanOrEqual(4.5);}
   await testInfo.attach(`readability-${palette}-${mode}`,{body:JSON.stringify(readability,null,2),contentType:"application/json"});
   await expect(page.getByRole("menu")).toHaveCount(0);
   const screenshot=testInfo.outputPath(`${palette}-${mode.toLowerCase()}.png`);await page.screenshot({path:screenshot,fullPage:true,animations:"disabled"});await testInfo.attach(`palette-${palette}-${mode.toLowerCase()}`,{path:screenshot,contentType:"image/png"});
  }
  await page.reload();await expect(page.locator("html")).toHaveAttribute("data-palette",palette);await expect(page.locator("html")).toHaveClass(/dark/);
 }
 expect(new Set(colors).size).toBe(6);
 await page.getByRole("button",{name:"Theme",exact:true}).click();await page.getByRole("menuitem",{name:"System",exact:true}).click();
 await page.emulateMedia({colorScheme:"light"});await expect(page.locator("html")).toHaveClass(/light/);await expect(page.locator("html")).toHaveAttribute("data-palette","jade");
 await page.emulateMedia({colorScheme:"dark"});await expect(page.locator("html")).toHaveClass(/dark/);await expect(page.locator("html")).toHaveAttribute("data-palette","jade");
 await page.goto(`/${workspace.slug}/settings?tab=preferences`);
 await expect(page.getByRole("heading",{name:"Appearance",exact:true})).toBeVisible();
 await expect(page.getByRole("button",{name:"Color scheme",exact:true})).toHaveCount(2);
});

test("desktop navigation is compact and controls keep consistent typography",async({page,workspace},testInfo)=>{
 await page.setViewportSize({width:1440,height:1000});await page.goto(`/${workspace.slug}/issues`);
 await expect(page.getByText(workspace.issueTitle,{exact:true}).first()).toBeVisible();
 const side=page.locator('[data-slot="sidebar-inner"]');
 const geometry=await side.evaluate(element=>{
  const content=element.querySelector('[data-slot="sidebar-content"]')!,groups=[...content.querySelectorAll(':scope > [data-slot="sidebar-group"]')];
  const links=[...content.querySelectorAll<HTMLAnchorElement>('a[data-sidebar="menu-button"]')];
  return {heights:links.map(link=>link.getBoundingClientRect().height),groupGap:getComputedStyle(content).gap,menuGaps:[...content.querySelectorAll('[data-slot="sidebar-menu"]')].map(menu=>getComputedStyle(menu).gap),labels:groups.map(g=>g.querySelector('[data-slot="sidebar-group-label"]')).filter(Boolean).map(e=>({height:e!.getBoundingClientRect().height,weight:getComputedStyle(e!).fontWeight})),indent:getComputedStyle(groups[1]!.querySelector('[data-slot="sidebar-group-content"]')!).paddingInlineStart};
 });
 expect(geometry.heights.length).toBeGreaterThan(5);for(const height of geometry.heights)expect(height).toBe(36);
 expect(geometry.groupGap).toBe("12px");for(const gap of geometry.menuGaps)expect(gap).toBe("2px");
 for(const label of geometry.labels){expect(label.height).toBe(24);expect(label.weight).toBe("500")};expect(geometry.indent).toBe("8px");
 await side.getByRole("button",{name:"New Issue",exact:true}).click();
 const dialog=page.getByRole("dialog",{name:"Quick create issue",exact:true});await expect(dialog).toBeVisible();
 const editor=dialog.locator('.rich-text-editor[contenteditable="true"]');await expect(editor).toBeVisible();
 const appearance=await dialog.evaluate(element=>{const editor=element.querySelector('.rich-text-editor[contenteditable="true"]')!,buttons=[...element.querySelectorAll('[data-slot="button"]')].filter(b=>b.getBoundingClientRect().height>0);return {font:getComputedStyle(element).fontFamily,editorSize:getComputedStyle(editor).fontSize,editorLine:getComputedStyle(editor).lineHeight,buttonSizes:buttons.map(b=>getComputedStyle(b).fontSize)}});
 expect(appearance.editorSize).toBe("15px");expect(parseFloat(appearance.editorLine)).toBeGreaterThanOrEqual(24);expect(appearance.buttonSizes.length).toBeGreaterThan(0);for(const size of appearance.buttonSizes)expect(["13px","14px"]).toContain(size);
 await page.screenshot({path:testInfo.outputPath("unified-dialog.png"),fullPage:true,animations:"disabled"});await testInfo.attach("unified-dialog",{path:testInfo.outputPath("unified-dialog.png"),contentType:"image/png"});
 await page.keyboard.press("Escape");await expect(dialog).toHaveCount(0);await expectNoPageOverflow(page);
 await page.setViewportSize({width:1200,height:900});
 const collapsed=page.locator('[data-slot="sidebar"][data-collapsible="offcanvas"]');await expect(collapsed).toHaveCount(1);
 await expect.poll(()=>collapsed.locator('[data-slot="sidebar-gap"]').evaluate(e=>e.getBoundingClientRect().width)).toBe(0);
 const folded=await collapsed.locator('[data-slot="sidebar-container"]').evaluate(e=>({right:e.getBoundingClientRect().right,width:e.getBoundingClientRect().width}));
 expect(folded.right).toBeLessThanOrEqual(1);
 await expectNoPageOverflow(page);await page.setViewportSize({width:1440,height:1000});
 await expect(page.locator('[data-slot="sidebar"][data-state="expanded"]')).toBeVisible();
 await testInfo.attach("navigation-density",{body:JSON.stringify({geometry,appearance,folded},null,2),contentType:"application/json"});
});

test("narrow-screen review and sidebar remain operable using keyboard focus", async ({ page, workspace }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`/${workspace.slug}/issues/${workspace.issueId}`);
  await expect(page.getByText("Evidence and review", { exact: true })).toBeVisible();
  const toggle = page.getByRole("button", { name: "Toggle left sidebar", exact: true }).first();
  await expect(toggle).toBeVisible();
  await toggle.focus();
  await page.keyboard.press("Enter");
  const inboxLink = page.locator(`a[data-sidebar="menu-button"][href="/${workspace.slug}/inbox"]`);
  await expect(inboxLink).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inboxLink).toBeHidden();
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(inboxLink).toBeVisible();
  await inboxLink.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/${workspace.slug}/inbox`));
  await expect(inboxLink).toBeHidden();
  await expect(page.getByText("No notifications", { exact: true })).toBeVisible();
  await expectNoPageOverflow(page);
  await page.goto(`/${workspace.slug}/issues/${workspace.issueId}`);
  const summary = page.getByText("Evidence and review", { exact: true });
  await expect(summary).toBeVisible();
  await summary.focus();
  await expect(summary).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(summary.locator("..")).toHaveAttribute("open", "");
  const reference = page.getByLabel("Evidence reference", { exact: true });
  await expect(reference).toBeEditable();
  await reference.focus();
  await page.keyboard.insertText(`https://example.test/narrow/${workspace.issueId}`);
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Version", { exact: true })).toBeFocused();
  await page.keyboard.insertText("keyboard-v1");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Evidence type", { exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Source", { exact: true })).toBeFocused();
  await page.keyboard.insertText("keyboard-acceptance");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "Reviewer", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  const submit = page.getByRole("button", { name: "Submit evidence", exact: true });
  await expect(submit).toBeFocused();
  const saved = page.waitForResponse((r) => r.url().endsWith(`/issues/${workspace.issueId}/evidence`) && r.request().method() === "POST");
  await page.keyboard.press("Enter");
  const response = await saved;
  expect(response.status()).toBe(201);
  const evidence = await response.json() as { id: string };
  const card = page.locator(`#evidence-${evidence.id}`);
  const conclusion = card.getByRole("combobox", { name: "Conclusion", exact: true });
  await expect(conclusion).toBeVisible();
  await conclusion.focus();
  await expect(conclusion).toBeFocused();
  await page.keyboard.press("c");
  await expect(conclusion).toHaveValue("confirmed");
  await page.keyboard.press("Tab");
  const reason = card.getByRole("textbox", { name: "Reason", exact: true });
  await expect(reason).toBeFocused();
  await page.keyboard.insertText("Verified through keyboard controls on a narrow screen");
  await page.keyboard.press("Tab");
  await expect(card.getByRole("button", { name: "Submit decision", exact: true })).toBeFocused();
  await expectNoPageOverflow(page);
  const decided = page.waitForResponse((r) => r.url().endsWith(`/issues/${workspace.issueId}/review-decisions`) && r.request().method() === "POST");
  await page.keyboard.press("Enter");
  expect((await decided).status()).toBe(201);
  await expect(card.getByRole("button", { name: "Submit decision", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(summary).toBeVisible();
  await summary.focus();
  await expect(summary).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(card.getByText("Verified through keyboard controls on a narrow screen", { exact: true })).toBeVisible();
  await expectNoPageOverflow(page);
  expect(errors).toEqual([]);
});
