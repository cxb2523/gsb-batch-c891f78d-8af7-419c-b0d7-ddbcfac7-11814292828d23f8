"use client";

import { DetailedHTMLProps, HTMLAttributes, ReactNode, useContext, JSX } from "react";
import { DefaultFallback, groupFallbackWrapperStyle } from "./DefaultFallback";
import { SciChartGroup } from "./SciChartGroup";
import { SciChartGroupContext } from "./SciChartGroupContext";
import { IInitResult, IStateClassNames } from "./types";
import { mergeStateClassNames } from "./utils";
import { defaultGroupStateClassNames } from "./stateClassNames";

type TDivProps = DetailedHTMLProps<HTMLAttributes<HTMLDivElement>, HTMLDivElement>;

/** Props for {@link ChartGroupLoader}: a div's own props, plus the group's loading, init and state-class options */
export type TChartGroupLoaderProps = TDivProps & {
    /** a component that would be rendered while the charts are being initialized */
    fallback?: ReactNode | undefined;
    /** called once all charts are initialized, while the fallback is still shown */
    onInit?: (chartInitResults: IInitResult[]) => void;
    /**
     * called once all charts are initialized and have rendered at least once, after the fallback is removed;
     * see {@link IStateClassNames.rendered}
     */
    onRendered?: (chartInitResults: IInitResult[]) => void;
    /** a callback function used when an initialization function has thrown an error */
    onInitError?: (error: any) => void;
    /**
     * called once when the group is unmounted, with the charts that are still in it and have finished
     * initializing; charts unmounted earlier are not included
     */
    onDelete?: (chartInitResults: IInitResult[]) => void;
    /**
     * class names added to the element as the charts within the group reach each state;
     * a state left out uses its {@link defaultGroupStateClassNames} entry, and an empty string adds no class
     */
    stateClassNames?: Partial<IStateClassNames>;
};

type TGroupContentProps = Omit<TDivProps, "children"> & {
    fallback: ReactNode | undefined;
    stateClassNames: Partial<IStateClassNames> | undefined;
    className: string | undefined;
    children: ReactNode;
};

/**
 * The group's element. Derives the fallback and the state classes from the group's reported state, so when
 * a chart joins an initialized group the fallback comes back until the group has caught up with it.
 */
const GroupContent = ({
    fallback,
    stateClassNames,
    className,
    children,
    ...divProps
}: TGroupContentProps): JSX.Element => {
    const groupState = useContext(SciChartGroupContext);
    // These flags come from the group's committed report, so the fallback goes away in the commit that ran
    // onInit - while it was still on screen for onInit itself - and the rendered class follows onRendered
    const isInitialized = groupState?.groupInitReported ?? false;
    const isRendered = groupState?.groupRenderedReported ?? false;

    return (
        <div
            {...divProps}
            className={mergeStateClassNames(
                className,
                { isInitialized, isRendered },
                stateClassNames,
                defaultGroupStateClassNames
            )}
            style={{ position: "relative", ...divProps.style }}
        >
            {children}
            {/* both branches are wrapped, so the default overlay is layered above the
                per-chart overlays exactly as a custom one is */}
            {!isInitialized ? (
                <div style={groupFallbackWrapperStyle}>{fallback ? fallback : <DefaultFallback />}</div>
            ) : null}
        </div>
    );
};

/** The purpose of this component is to hide UI behind a spinner until the charts within it are initialized */
export const ChartGroupLoader = (props: TChartGroupLoaderProps): JSX.Element => {
    const { fallback, onInit, onRendered, onInitError, onDelete, stateClassNames, className, ...divProps } = props;

    return (
        <SciChartGroup onInit={onInit} onRendered={onRendered} onInitError={onInitError} onDelete={onDelete}>
            {/* the fallback is absolutely positioned and must resolve against this element,
                so it needs a positioned ancestor here - without it the overlay escapes to the
                nearest positioned ancestor (often the page) and lands offset from the group.
                A caller's own position wins, since divProps.style is spread last. */}
            <GroupContent {...divProps} fallback={fallback} stateClassNames={stateClassNames} className={className}>
                {props.children}
            </GroupContent>
        </SciChartGroup>
    );
};
