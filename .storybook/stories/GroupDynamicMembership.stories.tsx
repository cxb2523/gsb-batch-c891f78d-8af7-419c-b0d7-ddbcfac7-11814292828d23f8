import type { Meta, StoryObj } from "@storybook/react-webpack5";
import { useEffect, useRef, useState, JSX } from "react";
import { NumericAxis, SciChartSurface } from "scichart";
import { ChartGroupLoader, IInitResult, SciChartReact } from "scichart-react";

/**
 * Stories for tests/group-dynamic-membership.spec.ts. Logs every group callback with the charts it received,
 * and lets a test add or remove a chart while the group is mounted.
 */

/** One logged group callback */
export type TGroupLogEntry = {
    step: "onInit" | "onRendered" | "onInitError" | "onDelete";
    /** the chart titles passed to the callback, in order */
    charts: string[];
    /** whether the group's fallback was in the DOM at the moment of the call */
    fallbackShown: boolean;
};

declare global {
    interface Window {
        groupLog: TGroupLogEntry[];
        /** adds `count` charts to the group */
        addGroupCharts?: (count: number) => void;
        /** removes the chart with the given title from the group */
        removeGroupChart?: (title: string) => void;
        /** removes one chart and adds one in the same React update, so they land in one commit */
        replaceGroupChart?: (title: string) => void;
        /** unmounts the whole story */
        unmountGroup?: () => void;
    }
}

/** A title carried on each surface, so the test can tell which charts a callback received */
type TTitledInitResult = IInitResult & { title: string };

const isFallbackShown = (): boolean => document.querySelector('[data-testid="group-fallback"]') !== null;

const log = (step: TGroupLogEntry["step"], initResults: IInitResult[] = []): void => {
    window.groupLog ??= [];
    window.groupLog.push({
        step,
        charts: initResults.map(initResult => (initResult as TTitledInitResult).title),
        fallbackShown: isFallbackShown()
    });
};

const Fallback = (): JSX.Element => <div data-testid="group-fallback">Loading...</div>;

const chartStyle = { width: 200, height: 150 };

/** The chart titles the story starts with */
const INITIAL_CHARTS = ["A", "B"];

/**
 * A group of dynamically rendered charts. A test adds or removes charts through the functions on
 * `window`, which this component exposes on mount.
 */
const DynamicGroup = ({ failingCharts }: { failingCharts?: string[] }): JSX.Element => {
    const [titles, setTitles] = useState<string[]>(INITIAL_CHARTS);
    const [mounted, setMounted] = useState(true);
    // monotonic, so an added chart gets a title no removed chart can collide with
    const nextTitleIndexRef = useRef(INITIAL_CHARTS.length + 1);

    useEffect(() => {
        window.addGroupCharts = (count: number) => {
            setTitles(current => {
                const next = [...current];

                for (let i = 0; i < count; i++) {
                    next.push(`C${nextTitleIndexRef.current}`);
                    nextTitleIndexRef.current += 1;
                }

                return next;
            });
        };

        window.removeGroupChart = (title: string) => {
            setTitles(current => current.filter(currentTitle => currentTitle !== title));
        };

        window.replaceGroupChart = (title: string) => {
            setTitles(current => {
                const nextTitle = `C${nextTitleIndexRef.current}`;
                nextTitleIndexRef.current += 1;

                return [...current.filter(currentTitle => currentTitle !== title), nextTitle];
            });
        };

        window.unmountGroup = () => setMounted(false);

        return () => {
            delete window.addGroupCharts;
            delete window.removeGroupChart;
            delete window.replaceGroupChart;
            delete window.unmountGroup;
        };
    }, []);

    if (!mounted) {
        return <div data-testid="group-unmounted" />;
    }

    return (
        <ChartGroupLoader
            fallback={<Fallback />}
            style={{ display: "flex", gap: 8 }}
            onInit={initResults => log("onInit", initResults)}
            onRendered={initResults => log("onRendered", initResults)}
            onDelete={initResults => {
                log("onDelete", initResults);
                window.dispatchEvent(
                    new CustomEvent("group-deleted", {
                        detail: initResults.map(initResult => (initResult as TTitledInitResult).title)
                    })
                );
            }}
            onInitError={error => {
                log("onInitError");
                console.error(error);
            }}
        >
            {titles.map(title => (
                <SciChartReact
                    key={title}
                    style={chartStyle}
                    initChart={async (rootElement): Promise<TTitledInitResult> => {
                        if (failingCharts?.includes(title)) {
                            throw new Error(`${title} failed`);
                        }

                        const { sciChartSurface, wasmContext } = await SciChartSurface.create(rootElement);
                        sciChartSurface.xAxes.add(new NumericAxis(wasmContext));
                        sciChartSurface.yAxes.add(new NumericAxis(wasmContext));

                        return { sciChartSurface, title };
                    }}
                >
                    <div>{title}</div>
                </SciChartReact>
            ))}
        </ChartGroupLoader>
    );
};

const meta = {
    title: "Tests/GroupDynamicMembership",
    component: DynamicGroup,
    // hidden from the sidebar and the docs; tests/visual.spec.ts skips "test-only" stories
    tags: ["!dev", "!autodocs", "test-only"]
} satisfies Meta<typeof DynamicGroup>;

export default meta;
type Story = StoryObj<typeof DynamicGroup>;

export const Basic: Story = { render: () => <DynamicGroup /> };

export const AddingFails: Story = { render: () => <DynamicGroup failingCharts={["C3"]} /> };

/** Every chart throws on init, so the group never initializes */
export const AllFail: Story = { render: () => <DynamicGroup failingCharts={[...INITIAL_CHARTS]} /> };
