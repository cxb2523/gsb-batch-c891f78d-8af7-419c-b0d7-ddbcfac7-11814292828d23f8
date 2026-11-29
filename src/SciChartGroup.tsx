"use client";

import { PropsWithChildren, useCallback, useEffect, useRef, useState, JSX } from "react";
import { SciChartGroupContext, TGroupChartState } from "./SciChartGroupContext";
import { IInitResult } from "./types";

export type TSciChartGroupProps = PropsWithChildren<{
    /**
     * a callback function used once every chart within the group is initialized, whichever happens last.
     * Called again whenever a chart has joined the group since the last call, once the group has caught up
     */
    onInit?: (chartInitResults: IInitResult[]) => void;
    /**
     * a callback function used once every chart within the group is initialized and has rendered at least once,
     * whichever happens last; see {@link IStateClassNames.rendered}. Called after {@link TSciChartGroupProps.onInit}.
     * Called again whenever a chart has joined the group since the last call, once it has rendered too
     */
    onRendered?: (chartInitResults: IInitResult[]) => void;
    /**
     * called once when the group is unmounted, with the charts that are still in it and have finished
     * initializing; charts unmounted earlier are not included
     */
    onDelete?: (chartInitResults: IInitResult[]) => void;
    onInitError?: (error: any) => void;
}>;

/** The charts currently in the group. Replaced on every change, never mutated in place */
type TCharts = ReadonlyMap<any, TGroupChartState>;

type TGroupState = {
    groupInitialized: boolean;
    groupRendered: boolean;
    groupInitReported: boolean;
    groupRenderedReported: boolean;
    charts: TCharts;
};

/**
 * Derives the state of a group from the state of its charts and the chart sets already reported
 * @param charts the state of each chart within the group
 * @param initReported the chart ids `onInit` has reported
 * @param renderedReported the chart ids `onRendered` has reported
 * @returns the group state
 */
function getGroupState(
    charts: TCharts,
    initReported: ReadonlySet<unknown> | null,
    renderedReported: ReadonlySet<unknown> | null
): TGroupState {
    const chartStates = Array.from(charts.values());
    const chartIds = new Set(charts.keys());
    const groupInitialized = chartStates.length > 0 && chartStates.every(({ isInitialized }) => isInitialized);
    const groupRendered = groupInitialized && chartStates.every(({ isRendered }) => isRendered);
    // reported for this exact chart set; a change of membership - a chart joining or leaving - makes it
    // unmatched again until the callbacks report the new set
    const groupInitReported = groupInitialized && initReported !== null && isSubsetOf(chartIds, initReported);
    const groupRenderedReported = groupRendered && renderedReported !== null && isSubsetOf(chartIds, renderedReported);

    return { groupInitialized, groupRendered, groupInitReported, groupRenderedReported, charts };
}

/**
 * Collects the init result of every chart within a group
 * @param charts the state of each chart within the group
 * @returns the init results, or `undefined` while any chart has none
 */
function getGroupInitResults(charts: TCharts): IInitResult[] | undefined {
    const initResults = Array.from(charts.values()).map(({ initResult }) => initResult);

    if (!initResults.every((initResult): initResult is IInitResult => initResult !== null)) {
        return undefined;
    }

    return initResults;
}

/**
 * Collects the init result of the charts that are still in the group and have finished initializing
 * @param charts the state of each chart within the group
 * @returns the init results, in the order the charts joined
 */
function getInitializedChartInitResults(charts: TCharts): IInitResult[] {
    return Array.from(charts.values())
        .filter(({ isInitialized, initResult }) => isInitialized && initResult !== null)
        .map(({ initResult }) => initResult!);
}

/**
 * Tells whether every id of the first set is also in the second one
 * @param subset the set that may be contained
 * @param superset the set that may contain it
 * @returns whether the first set is contained in the second
 */
function isSubsetOf(subset: ReadonlySet<unknown>, superset: ReadonlySet<unknown>): boolean {
    if (subset.size > superset.size) {
        return false;
    }

    for (const id of subset) {
        if (!superset.has(id)) {
            return false;
        }
    }

    return true;
}

/**
 * Provides a common context for multiple wrapped {@link SciChartReact} elements.
 * Accepts callbacks used after all charts within the group are initialized, after they have also rendered,
 * and when they are unmounted.
 *
 * The group state is derived from the charts currently in it, so adding or removing a chart re-evaluates
 * it. A chart joining after the group initialized makes the group uninitialized again, and the callbacks
 * run again once every chart in the new set has caught up. Chart ids are per mount, so a chart that
 * unmounted and mounted again counts as a new chart.
 */
export const SciChartGroup = (props: TSciChartGroupProps): JSX.Element => {
    const { onInit, onRendered, onDelete } = props;

    // Immutable updates are what makes React see every change: each updater builds a new map rather than
    // mutating the previous one. Mutating one shared map in place would leave the snapshots passed to
    // React equal, and with concurrent rendering it could even discard an update made while a render is
    // in progress. The ref holds the latest map synchronously (commitCharts is the only writer), so
    // `onDelete` sees every chart still in the group even if charts leave in the same commit that
    // unmounts the group, and two updates in one batch build on each other rather than on stale state.
    const chartsRef = useRef<TCharts>(new Map());
    const [charts, setCharts] = useState<TCharts>(chartsRef.current);

    // Charts in a group unmount along with it, and their effect cleanups call back into this component
    // while it is already unmounting. Keep the ref current for `onDelete`, but don't enqueue state updates
    // on an unmounting component: React would retain the snapshots it never renders.
    const isUnmountingRef = useRef(false);

    const commitCharts = useCallback((updater: (current: TCharts) => TCharts) => {
        const next = updater(chartsRef.current);

        if (next === chartsRef.current) {
            return;
        }

        chartsRef.current = next;

        if (!isUnmountingRef.current) {
            setCharts(next);
        }
    }, []);

    const addChartToGroup = useCallback(
        (chart: any, isInitialized: boolean, initResult: IInitResult | null) => {
            commitCharts(current => {
                const next = new Map(current);
                next.set(chart, { isInitialized, isRendered: false, initResult });
                return next;
            });
        },
        [commitCharts]
    );

    const setChartRendered = useCallback(
        (chart: any) => {
            commitCharts(current => {
                const chartState = current.get(chart);

                if (!chartState || chartState.isRendered) {
                    return current;
                }

                const next = new Map(current);
                next.set(chart, { ...chartState, isRendered: true });
                return next;
            });
        },
        [commitCharts]
    );

    const removeChartFromGroup = useCallback(
        (chart: any) => {
            commitCharts(current => {
                if (!current.has(chart)) {
                    return current;
                }

                const next = new Map(current);
                next.delete(chart);
                return next;
            });
        },
        [commitCharts]
    );

    // read through refs, so the context keeps the same callbacks while always calling the current props
    const onInitErrorRef = useRef(props.onInitError);
    onInitErrorRef.current = props.onInitError;

    const onInitRef = useRef(onInit);
    onInitRef.current = onInit;

    const onRenderedRef = useRef(onRendered);
    onRenderedRef.current = onRendered;

    const onDeleteRef = useRef(onDelete);
    onDeleteRef.current = onDelete;

    const notifyError = useCallback((error: any): boolean => {
        if (!onInitErrorRef.current) {
            return false;
        }

        onInitErrorRef.current(error);

        return true;
    }, []);

    // The chart ids already reported by onInit / onRendered, held in state so the reported flags in the
    // context flip in the commit that ran the callback rather than in an effect afterwards. A new chart
    // set is reported once, and a set contained in the reported one is not reported again.
    const [initReported, setInitReported] = useState<ReadonlySet<unknown> | null>(null);
    const [renderedReported, setRenderedReported] = useState<ReadonlySet<unknown> | null>(null);

    // Counts onInit reports, so onRendered can tell that a report happened in an earlier commit and wait
    // for the commit that applied it. This is what keeps onRendered after the fallback is removed, even
    // when both callbacks become due in the same commit.
    const [initReportCount, setInitReportCount] = useState(0);
    const [renderedReportCount, setRenderedReportCount] = useState(0);

    const groupState = getGroupState(charts, initReported, renderedReported);

    useEffect(() => {
        const chartIds = new Set(charts.keys());

        if (!groupState.groupInitialized || groupState.groupInitReported) {
            return;
        }

        const initResults = getGroupInitResults(charts);

        if (initResults === undefined) {
            return;
        }

        // Report synchronously from the effect, then record the report, so the context tells the charts'
        // consumers the group is initialized in the commit that applied it - one after this one
        onInitRef.current?.(initResults);
        setInitReported(chartIds);
        setInitReportCount(count => count + 1);
        // Runs on every change of the group state; the reported set makes the callbacks run once per
        // chart set and ignore callback identity, which would report the same charts again
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [charts, groupState.groupInitialized, groupState.groupInitReported]);

    useEffect(() => {
        if (!groupState.groupRendered) {
            return;
        }

        // wait for the commit that applied the latest onInit report, so it has run strictly earlier
        if (initReportCount === 0 || initReportCount <= renderedReportCount) {
            return;
        }

        const chartIds = new Set(charts.keys());

        if (isSubsetOf(chartIds, renderedReported ?? new Set())) {
            return;
        }

        const initResults = getGroupInitResults(charts);

        if (initResults === undefined) {
            return;
        }

        onRenderedRef.current?.(initResults);
        setRenderedReported(chartIds);
        setRenderedReportCount(initReportCount);
        // Runs after onInit's report is committed and on every change of the group state; the recorded
        // set and count make it ignore callback or context identity, which would call onRendered again
        // for the same charts
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [charts, groupState.groupRendered, initReportCount]);

    useEffect(() => {
        // StrictMode runs this setup, its cleanup and this setup again on the same instance, so the flag
        // has to be reset here rather than assumed false for the life of the component
        isUnmountingRef.current = false;

        return () => {
            // From here on, the charts' own cleanups update the ref without re-rendering an unmounting
            // component, which would retain snapshots React never renders
            isUnmountingRef.current = true;

            // Called once, when the group itself unmounts. Charts that unmounted earlier have already
            // left the group, so they are not included; charts still initializing are not either
            if (!onDeleteRef.current) {
                return;
            }

            const initResults = getInitializedChartInitResults(chartsRef.current);

            if (initResults.length > 0) {
                onDeleteRef.current(initResults);
            }
        };
    }, []);

    const contextState = {
        groupInitialized: groupState.groupInitialized,
        groupRendered: groupState.groupRendered,
        groupInitReported: groupState.groupInitReported,
        groupRenderedReported: groupState.groupRenderedReported,
        charts,
        addChartToGroup,
        setChartRendered,
        removeChartFromGroup,
        notifyError
    };

    return <SciChartGroupContext.Provider value={contextState}>{props.children}</SciChartGroupContext.Provider>;
};
