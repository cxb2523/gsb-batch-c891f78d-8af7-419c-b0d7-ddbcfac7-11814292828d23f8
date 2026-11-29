import { expect, test, type Page } from "@playwright/test";
import type { TGroupLogEntry } from "../.storybook/stories/GroupDynamicMembership.stories";

/** Software rendering and a wasm download per story make loading slow */
const TIMEOUT = 120_000;

const openStory = (page: Page, name = "basic"): Promise<unknown> =>
    page.goto(`/iframe.html?viewMode=story&id=tests-groupdynamicmembership--${name}`, {
        waitUntil: "domcontentloaded"
    });

const getLog = (page: Page): Promise<TGroupLogEntry[]> =>
    page.evaluate(() => (window.groupLog ?? []).map(entry => ({ ...entry })));

/** Waits for the log to reach a length, then returns it */
const waitForLogLength = async (page: Page, length: number): Promise<TGroupLogEntry[]> => {
    await page.waitForFunction(expected => (window.groupLog ?? []).length >= expected, length, {
        timeout: TIMEOUT
    });

    return getLog(page);
};

const isFallbackShown = (page: Page): Promise<boolean> => page.locator('[data-testid="group-fallback"]').isVisible();

test.beforeEach(async ({ page }) => {
    // SciChart reads this at module load, so it must be set before navigation
    await page.addInitScript(() => localStorage.setItem("IS_WEB_GPU", "0"));
});

test("a chart added after the group initialized shows the fallback again until it renders", async ({ page }) => {
    await openStory(page);

    // the initial two charts: onInit before and onRendered after the fallback is removed
    const initial = await waitForLogLength(page, 2);
    expect(initial.map(({ step }) => step)).toEqual(["onInit", "onRendered"]);
    expect(initial[0]).toMatchObject({ charts: ["A", "B"], fallbackShown: true });
    expect(initial[1]).toMatchObject({ charts: ["A", "B"], fallbackShown: false });
    expect(await isFallbackShown(page)).toBe(false);

    // the third chart joins the group, which has to wait for it again
    await page.evaluate(() => window.addGroupCharts?.(1));
    await expect.poll(() => isFallbackShown(page), { timeout: TIMEOUT }).toBe(true);

    // then the group reports with every chart that is still there
    const afterAdding = await waitForLogLength(page, 4);
    expect(afterAdding.slice(2).map(({ step }) => step)).toEqual(["onInit", "onRendered"]);
    expect(afterAdding[2]).toMatchObject({ charts: ["A", "B", "C3"], fallbackShown: true });
    expect(afterAdding[3]).toMatchObject({ charts: ["A", "B", "C3"], fallbackShown: false });
    expect(await isFallbackShown(page)).toBe(false);
});

test("a chart removed from an initialized group is not reported again", async ({ page }) => {
    await openStory(page);
    await waitForLogLength(page, 2);

    // removing a chart leaves a set that was already reported: nothing new to say, no fallback either
    await page.evaluate(() => window.removeGroupChart?.("B"));
    await page.waitForTimeout(1000);

    const log = await getLog(page);
    expect(log.map(({ step }) => step)).toEqual(["onInit", "onRendered"]);
    expect(await isFallbackShown(page)).toBe(false);
});

test("adding a chart after a removal reports with the charts that are alive", async ({ page }) => {
    await openStory(page);
    await waitForLogLength(page, 2);

    await page.evaluate(() => window.removeGroupChart?.("B"));
    await page.evaluate(() => window.addGroupCharts?.(1));

    const log = await waitForLogLength(page, 4);
    expect(log.slice(2).map(({ step }) => step)).toEqual(["onInit", "onRendered"]);
    expect(log[2]).toMatchObject({ charts: ["A", "C3"], fallbackShown: true });
    expect(log[3]).toMatchObject({ charts: ["A", "C3"], fallbackShown: false });
});

test("replacing a chart in one update reports with the charts that remain", async ({ page }) => {
    await openStory(page);
    await waitForLogLength(page, 2);

    // B leaves in the same commit that C3 joins
    await page.evaluate(() => window.replaceGroupChart?.("B"));

    const log = await waitForLogLength(page, 4);
    expect(log.slice(2).map(({ step }) => step)).toEqual(["onInit", "onRendered"]);
    expect(log[2]).toMatchObject({ charts: ["A", "C3"], fallbackShown: true });
    expect(log[3]).toMatchObject({ charts: ["A", "C3"], fallbackShown: false });
    expect(await isFallbackShown(page)).toBe(false);
});

test("a chart joining after every chart was removed initializes the group again", async ({ page }) => {
    await openStory(page);
    await waitForLogLength(page, 2);

    // no chart is left, so the group is not initialized: the fallback is back until a chart joins
    await page.evaluate(() => {
        window.removeGroupChart?.("A");
        window.removeGroupChart?.("B");
    });
    await expect.poll(() => isFallbackShown(page), { timeout: TIMEOUT }).toBe(true);

    await page.evaluate(() => window.addGroupCharts?.(1));

    const log = await waitForLogLength(page, 4);
    expect(log.slice(2).map(({ step }) => step)).toEqual(["onInit", "onRendered"]);
    expect(log[2]).toMatchObject({ charts: ["C3"], fallbackShown: true });
    expect(log[3]).toMatchObject({ charts: ["C3"], fallbackShown: false });
    expect(await isFallbackShown(page)).toBe(false);
});

test("onDelete gets the charts still in the group, and not one unmounted earlier", async ({ page }) => {
    await openStory(page);
    await waitForLogLength(page, 2);

    const deleted = page.evaluate(
        () =>
            new Promise<string[]>(resolve => {
                window.addEventListener("group-deleted", event => resolve((event as CustomEvent<string[]>).detail), {
                    once: true
                });
            })
    );

    await page.evaluate(() => window.removeGroupChart?.("B"));
    await page.evaluate(() => window.unmountGroup?.());

    expect(await deleted).toEqual(["A"]);
});

test("a group whose charts all fail never initializes and reports every error", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));

    await openStory(page, "all-fail");
    await page.waitForFunction(() => (window.groupLog ?? []).filter(({ step }) => step === "onInitError").length >= 2, {
        timeout: TIMEOUT
    });
    await page.waitForTimeout(1000);

    const log = await getLog(page);
    // neither onInit nor onRendered: no chart ever initialized, so the fallback stays and no class is added
    expect(log.map(({ step }) => step)).toEqual(["onInitError", "onInitError"]);
    expect(await isFallbackShown(page)).toBe(true);
    await expect(page.locator(".scichart_group_initialized, .scichart_group_rendered")).toHaveCount(0);
    expect(pageErrors).toEqual([]);
});

test("an added chart that fails to initialize keeps the group uninitialized and reports to onInitError", async ({
    page
}) => {
    await openStory(page, "adding-fails");
    await waitForLogLength(page, 2);

    await page.evaluate(() => window.addGroupCharts?.(1));
    await page.waitForFunction(() => (window.groupLog ?? []).some(({ step }) => step === "onInitError"), {
        timeout: TIMEOUT
    });
    await page.waitForTimeout(1000);

    const log = await getLog(page);
    // no second onInit or onRendered: the failing chart never initialized
    expect(log.map(({ step }) => step)).toEqual(["onInit", "onRendered", "onInitError"]);
    expect(await isFallbackShown(page)).toBe(true);
    await expect(page.locator(".scichart_group_initialized, .scichart_group_rendered")).toHaveCount(0);
});
