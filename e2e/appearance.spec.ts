import { expect, test, type Page } from "@playwright/test";

async function expectBrandAssets(page: Page, palette: "claro" | "escuro") {
  const symbol = page.locator(".brand-symbol");
  const favicon = page.locator('link[rel~="icon"]');
  const assetName = "tuim-" + palette;
  await expect(symbol).toBeVisible();
  await expect(favicon).toHaveCount(1);
  await expect(favicon).toHaveAttribute("href", new RegExp(assetName));
  await expect.poll(() => symbol.evaluate(element =>
    getComputedStyle(element, "::before").backgroundImage,
  )).toContain(assetName);

  const artwork = await symbol.evaluate(element => {
    const image = getComputedStyle(element, "::before").backgroundImage;
    const url = image.match(/url\(["']?([^"')]+)["']?\)/)?.[1];
    if (!url) throw new Error("A marca não contém uma imagem.");
    return url;
  });
  const icon = await favicon.evaluate((link: HTMLLinkElement) => {
    if (link.media && !matchMedia(link.media).matches) throw new Error("O navegador ignora o ícone neste tema do sistema.");
    return link.href;
  });

  for (const url of new Set([artwork, icon])) {
    expect(new URL(url).origin).toBe(new URL(page.url()).origin);
    const response = await page.request.get(url);
    await expect(response).toBeOK();
    expect(response.headers()["content-type"]).toMatch(/^image\//);
    const size = await page.evaluate(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return Math.min(image.naturalWidth, image.naturalHeight);
    }, url);
    expect(size).toBeGreaterThanOrEqual(16);
  }
}

test("o login cabe no celular e conserva o tema ao recarregar", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Informe a baseURL do servidor de testes.");
  const origin = new URL(baseURL).origin;
  const externalAssets = new Set<string>();
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (["http:", "https:"].includes(url.protocol) && url.origin !== origin) {
      externalAssets.add(url.origin);
    }
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/login");
  await expect(page).toHaveTitle("Tuim Firebird Studio");
  await expect(page.getByRole("region", { name: "Tuim Firebird Studio" }).getByText("Firebird Studio", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Entrar no Tuim" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Entrar", exact: true })).toBeInViewport();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-theme", "cm-green");
  await expect(root).toHaveAttribute("data-layout", "a");
  await expectBrandAssets(page, "claro");
  const lightCanvas = await page.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor);
  await page.getByRole("button", { name: "Usar tema escuro" }).click();
  await expect(root).toHaveAttribute("data-theme", "cm-dark");
  await expect(root).toHaveAttribute("data-layout", "a");
  await expectBrandAssets(page, "escuro");
  await expect.poll(() =>
    page.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor),
  ).not.toBe(lightCanvas);

  await page.reload();
  await expect(page.getByRole("button", { name: "Entrar", exact: true })).toBeEnabled();
  await expect(root).toHaveAttribute("data-theme", "cm-dark");
  await expect(root).toHaveAttribute("data-layout", "a");
  await expectBrandAssets(page, "escuro");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("button", { name: "Alternar para tema Linha" }).press("Enter");
  await expect(root).toHaveAttribute("data-layout", "b");
  await expect(root).toHaveAttribute("data-theme", "cm-dark");
  await page.getByRole("button", { name: "Usar tema claro" }).click();
  await expect(root).toHaveAttribute("data-theme", "cm-green");
  await expect(root).toHaveAttribute("data-layout", "b");
  await expectBrandAssets(page, "claro");
  await page.reload();
  await expect(page.getByRole("button", { name: "Entrar", exact: true })).toBeEnabled();
  await expect(root).toHaveAttribute("data-layout", "b");
  await expect(root).toHaveAttribute("data-theme", "cm-green");
  await expectBrandAssets(page, "claro");
  await page.getByRole("button", { name: "Alternar para tema Cartões" }).click();
  await expect(root).toHaveAttribute("data-layout", "a");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect([...externalAssets]).toEqual([]);
});

test("os dois layouts centralizam o acesso no quarto direito e mantêm as dimensões ao trocar a paleta", async ({page})=>{
  await page.setViewportSize({width:1672,height:941});
  await page.goto("/login");
  const login=page.getByRole("main");
  await expect(page.getByRole("button",{name:"Entrar",exact:true})).toBeEnabled();
  const measure=()=>login.evaluate(async el=>{
    await document.fonts.ready;
    const rect=(selector:string)=>{
      const item=el.querySelector(selector);
      if(!item) throw new Error("Elemento do login ausente");
      const {x,y,width,height}=item.getBoundingClientRect();
      return {x,y,width,height};
    };
    return {
      frame:rect(".access-card"), panel:rect(".access-form-panel"), form:rect(".access-form-body"), symbol:rect(".brand-symbol"),
      user:rect("input[name=identifier]"),password:rect("input[name=password]"),submit:rect("button[type=submit]"),
    };
  });
  for (const layout of ["Cartões","Linha"]) {
    if(layout==="Linha") await page.getByRole("button",{name:"Alternar para tema Linha"}).click();
    const light=await measure();
    expect(light.frame).toEqual({x:0,y:0,width:1672,height:941});
    expect(light.panel).toEqual({x:1254,y:0,width:418,height:941});
    expect(Math.abs(light.form.x+light.form.width/2-1463)).toBeLessThan(1);
    expect(Math.abs(light.form.y+light.form.height/2-470.5)).toBeLessThan(1);
    await page.getByRole("button",{name:"Usar tema escuro"}).press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-theme","cm-dark");
    expect(await measure()).toEqual(light);
    await page.getByRole("button",{name:"Usar tema claro"}).click();
  }
  await page.setViewportSize({width:320,height:480});
  const user=page.getByLabel("Usuário ou e-mail",{exact:true});
  await user.focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Senha",{exact:true})).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button",{name:"Mostrar senha"})).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button",{name:"Entrar",exact:true})).toBeFocused();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBe(0);
});
