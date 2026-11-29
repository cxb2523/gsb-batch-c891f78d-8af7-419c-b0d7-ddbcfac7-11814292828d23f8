"use client";

import { createContext } from "react";
import { IInitResult } from "./types";

/** @ignore */
export type TGroupChartState = { isInitialized: boolean; isRendered: boolean; initResult: IInitResult | null };

type TSciChartGroupContext = {
    /** whether every chart currently in the group is initialized */
    groupInitialized: boolean;
    /** whether every chart currently in the group is initialized and has rendered at least once */
    groupRendered: boolean;
    /**
     * whether every chart currently in the group is initialized and `onInit` has reported them. False while
     * the group's fallback is on screen; it becomes true in the commit that removes the fallback
     */
    groupInitReported: boolean;
    /**
     * whether every chart currently in the group has rendered and `onRendered` has reported them. Reached
     * in a commit after {@link groupInitReported}, never in the same one
     */
    groupRenderedReported: boolean;
    /** the state of each chart currently in the group; replaced, never mutated, so React sees each change */
    charts: ReadonlyMap<any, TGroupChartState>;
    addChartToGroup: (chart: any, isInitialized: boolean, initResult: IInitResult | null) => void;
    setChartRendered: (chart: any) => void;
    removeChartFromGroup: (chart: any) => void;
    /** passes an init error to the group's `onInitError`; returns whether the group has one */
    notifyError: (error: any) => boolean;
};

/** The context provided within a {@link SciChartGroup} */
export const SciChartGroupContext = createContext<TSciChartGroupContext | undefined>(undefined);
