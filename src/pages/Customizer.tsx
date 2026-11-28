import { useState } from "react";
import { Helmet, HelmetProvider } from "react-helmet-async";
import { AnimatePresence, motion } from "motion/react";
import { useSnapshot } from "valtio";

import state from "../store";
import { download } from "../assets";
import { downloadCanvasToImage, reader } from "../config/helpers";
import {
  EditorTabs,
  FilterTabs,
  FilterTabProperties,
  DecalTypes,
  type DecalKey,
  type EditorTabName,
  type FilterTabName,
} from "../config/constants";
import { fadeAnimation, slideAnimation } from "../config/motion";
import {
  AIPicker,
  ColorPicker,
  CustomButton,
  FilePicker,
  Tab,
} from "../components";
import type {
  DalleErrorResponse,
  DalleSuccessResponse,
  GenerateResult,
} from "../../shared/dalle";

// Customizer
const Customizer = () => {
  // current snapshot state
  const snap = useSnapshot(state);

  // file state
  const [file, setFile] = useState<File | null>(null);
  const [prompt, setPrompt] = useState("");

  // img loading state
  const [generatingImg, setGeneratingImg] = useState(false);

  // active tab state
  const [activeEditorTab, setActiveEditorTab] = useState<EditorTabName | "">(
    "",
  );

  // handle active filter tab (the toggle state lives only in the store)
  const handleActiveFilterTab = (tabName: FilterTabName) => {
    const property = FilterTabProperties[tabName];
    state[property] = !snap[property];
  };

  // handle decals
  const handleDecals = (type: DecalKey, result: string) => {
    // current decal type
    const decalType = DecalTypes[type];

    // set current decal property to result
    state[decalType.stateProperty] = result;

    // always reveal the decal that was just written, leaving the other switch alone
    state[FilterTabProperties[decalType.filterTab]] = true;
  };

  // read file from input
  const readFile = (type: DecalKey) => {
    if (!file) return;

    reader(file).then((result) => {
      handleDecals(type, result);
      setFile(null);
      setActiveEditorTab("");
    });
  };

  // handle input submit
  const handleSubmit = async (type: DecalKey): Promise<GenerateResult> => {
    if (!prompt.trim()) {
      return { ok: false, message: "Please enter a prompt" };
    }

    try {
      // set loading to true
      setGeneratingImg(true);

      // fetch dalle api response
      const response = await fetch("/api/v1/dalle", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          prompt,
          type,
        }),
      });

      let data: DalleSuccessResponse | DalleErrorResponse;
      try {
        data = (await response.json()) as
          | DalleSuccessResponse
          | DalleErrorResponse;
      } catch {
        return {
          ok: false,
          message:
            response.status === 404
              ? "AI generation needs the full app server. Run netlify-cli dev."
              : "Failed to generate image. Please try again.",
        };
      }

      if (!response.ok || !("photo" in data) || !data.photo) {
        const message =
          "message" in data ? data.message : "Failed to generate image";
        const needsApiKey =
          "code" in data && data.code === "invalid_api_key";

        return { ok: false, message, needsApiKey };
      }

      // handle decals
      handleDecals(type, `data:image/png;base64,${data.photo}`);
      setActiveEditorTab("");
      setPrompt("");
      return { ok: true };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to generate image";
      return { ok: false, message };
    } finally {
      // set loading to false
      setGeneratingImg(false);
    }
  };

  // show tab content depending on the active tab
  const generateTabContent = () => {
    switch (activeEditorTab) {
      // color picker
      case "colorpicker":
        return <ColorPicker />;

      // file picker
      case "filepicker":
        return <FilePicker file={file} setFile={setFile} readFile={readFile} />;

      // ai picker
      case "aipicker":
        return (
          <AIPicker
            prompt={prompt}
            setPrompt={setPrompt}
            generatingImg={generatingImg}
            handleSubmit={handleSubmit}
          />
        );

      default:
        return null;
    }
  };

  return (
    <HelmetProvider>
      <AnimatePresence>
        {/* show only if not on home page */}
        {!snap.intro && (
          <>
            {/* change headers */}
            <Helmet>
              <title>3D T-Shirt Customizer</title>
              <meta
                name="theme-color"
                media="(prefers-color-scheme: dark)"
                content={snap.color}
              />
            </Helmet>

            {/* editor tabs */}
            <motion.div
              key="custom"
              className="absolute top-0 left-0 z-10"
              {...slideAnimation("left")}
            >
              <div className="flex items-center min-h-screen">
                <div className="editortabs-container tabs">
                  {EditorTabs.map((tab) => (
                    <Tab
                      key={tab.name}
                      tab={tab}
                      handleClick={() => setActiveEditorTab(tab.name)}
                    />
                  ))}

                  {/* tab contents and toggle */}
                  {generateTabContent()}
                </div>
              </div>
            </motion.div>

            {/* Go Back Button */}
            <motion.div
              className="absolute z-10 top-5 right-5"
              {...fadeAnimation}
            >
              <CustomButton
                type="filled"
                title="Go Back"
                handleClick={() => (state.intro = true)}
                customStyles="w-fit px-4 py-2.5 font-bold text-sm"
              />
            </motion.div>

            {/* filter tabs */}
            <motion.div
              className="filtertabs-container"
              {...slideAnimation("up")}
            >
              {FilterTabs.map((tab) => (
                <Tab
                  key={tab.name}
                  tab={tab}
                  isFilterTab
                  isActiveTab={snap[FilterTabProperties[tab.name]]}
                  handleClick={() => handleActiveFilterTab(tab.name)}
                />
              ))}

              {/* Download button */}
              <button className="download-btn" onClick={downloadCanvasToImage}>
                <img
                  src={download}
                  alt="download_image"
                  className="w-3/5 h-3/5 object-contain"
                />
              </button>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </HelmetProvider>
  );
};

export default Customizer;
