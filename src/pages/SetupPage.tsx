import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { useAppStore } from "../store/appStore";
import { RestoreStep } from "../components/setup/RestoreStep";
import { WelcomeStep } from "../components/setup/WelcomeStep";
import { RcloneConfigStep } from "../components/setup/RcloneConfigStep";
import { ApiKeysStep } from "../components/setup/ApiKeysStep";
import { LibrariesStep } from "../components/setup/LibrariesStep";
import { SetupSteps } from "../components/setup/SetupSteps";

// rclone config comes first now: it is the transport for restoring a backup,
// so there is nothing useful to do before it is loaded.
const STEPS = [
  { number: 1, id: "rclone",    label: "Rclone" },
  { number: 2, id: "restore",   label: "Restore" },
  { number: 3, id: "apikeys",   label: "API Keys" },
  { number: 4, id: "libraries", label: "Libraries" },
] as const;

type StepId = typeof STEPS[number]["id"];

export function SetupPage() {
  const [stepId, setStepId] = useState<StepId>("rclone");
  const { completeSetup } = useAppStore();
  const navigate = useNavigate();

  const currentStep = STEPS.find((s) => s.id === stepId)!;

  const next = () => {
    const idx = STEPS.findIndex((s) => s.id === stepId);
    const nextStep = STEPS[idx + 1];
    if (nextStep) setStepId(nextStep.id);
    else finish();
  };

  const prev = () => {
    const idx = STEPS.findIndex((s) => s.id === stepId);
    const prevStep = STEPS[idx - 1];
    if (prevStep) setStepId(prevStep.id);
  };

  const finish = () => {
    completeSetup();
    navigate("/home");
  };

  return (
    <div className="h-screen max-h-screen overflow-y-auto bg-void flex flex-col items-center px-6">
      <div className="w-full max-w-2xl my-auto py-10">
        {/* Progress indicator */}
        <div className="flex justify-center mb-10">
          <SetupSteps
            steps={STEPS.map((s) => ({ number: s.number, label: s.label }))}
            currentStep={currentStep.number}
          />
        </div>

        <AnimatePresence mode="wait">
          <motion.div
            key={stepId}
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            transition={{ duration: 0.25 }}
          >
            {stepId === "rclone" && (
              <RcloneConfigStep onNext={next} onBack={prev} />
            )}
            {stepId === "restore" && (
              <RestoreStep onNext={next} onBack={prev} />
            )}
            {stepId === "apikeys" && (
              <ApiKeysStep onNext={next} onBack={prev} />
            )}
            {stepId === "libraries" && (
              <LibrariesStep onNext={finish} onBack={prev} />
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
