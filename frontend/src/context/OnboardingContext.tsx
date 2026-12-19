import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "./AuthContext";
import {
  emitOnboardingPrepare,
  onboardingStorageKey,
  readOnboardingDone,
  writeOnboardingDone,
  emitOnboardingFinished,
} from "../onboarding/onboardingStorage";
import { ONBOARDING_STEPS, type OnboardingStepDef } from "../onboarding/onboardingSteps";
import { onboardingStepsFor, tryGetBook } from "../books/registry";
import { readSelectedTextbookId } from "../learningTextbooks";
import { getOrCreateStudentId } from "../utils/studentId";
import { stageBusy } from "../voice/stage";

type OnboardingContextValue = {
  active: boolean;
  /** The running tour's steps, chosen from the selected book when it starts. */
  steps: OnboardingStepDef[];
  stepIndex: number;
  stepCount: number;
  startOnboarding: (opts?: { force?: boolean }) => void;
  tryAutoStart: () => void;
  nextStep: () => void;
  skipOnboarding: () => void;
};

const OnboardingContext = createContext<OnboardingContextValue | null>(null);

export function OnboardingProvider({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  const guestIdRef = useRef(getOrCreateStudentId());
  const autoStartedRef = useRef(false);
  const [active, setActive] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [forceRun, setForceRun] = useState(false);
  const [steps, setSteps] = useState<OnboardingStepDef[]>(ONBOARDING_STEPS);

  // Each book with its own tour (IEOR 4709) is remembered separately, so a guest or user
  // who has seen the FOCS tour still gets that book's tour the first time they open it.
  const [bookId, setBookId] = useState(() => readSelectedTextbookId());
  useEffect(() => {
    const sync = () => setBookId(readSelectedTextbookId());
    window.addEventListener("ai-tutor-textbook-changed", sync);
    return () => window.removeEventListener("ai-tutor-textbook-changed", sync);
  }, []);
  const tourBookId = tryGetBook(bookId)?.onboarding?.steps ? bookId : null;

  const storageKey = useMemo(
    () => onboardingStorageKey(user?.uid ?? null, guestIdRef.current, tourBookId),
    [user?.uid, tourBookId]
  );

  // The tour that is running is the one marked done, even if the book changes meanwhile.
  const runningKeyRef = useRef(storageKey);
  const finish = useCallback(() => {
    writeOnboardingDone(runningKeyRef.current);
    emitOnboardingFinished();
    setActive(false);
    setStepIndex(0);
    setForceRun(false);
  }, []);

  const startOnboarding = useCallback(
    (opts?: { force?: boolean }) => {
      const force = opts?.force === true;
      if (!force && readOnboardingDone(storageKey)) return;
      setForceRun(force);
      runningKeyRef.current = storageKey;
      setSteps(onboardingStepsFor(bookId));
      setStepIndex(0);
      emitOnboardingPrepare();
      window.setTimeout(() => setActive(true), 320);
    },
    [storageKey, bookId]
  );

  const tryAutoStart = useCallback(() => {
    if (loading || active || forceRun) return;
    if (readOnboardingDone(storageKey)) return;
    if (location.pathname !== "/learning") return;
    if (autoStartedRef.current) return;
    if (stageBusy()) return; // talking with the tutor: the tour waits for the next visit
    autoStartedRef.current = true;
    startOnboarding();
  }, [active, forceRun, loading, location.pathname, startOnboarding, storageKey]);

  useEffect(() => {
    if (location.pathname !== "/learning") {
      autoStartedRef.current = false;
    }
  }, [location.pathname]);

  // Switching to a book whose tour has not been seen offers that tour.
  useEffect(() => {
    autoStartedRef.current = false;
  }, [storageKey]);

  useEffect(() => {
    if (loading || location.pathname !== "/learning") return;
    const timer = window.setTimeout(() => tryAutoStart(), 450);
    return () => window.clearTimeout(timer);
  }, [loading, location.pathname, tryAutoStart, user?.uid, storageKey]);

  const nextStep = useCallback(() => {
    if (stepIndex >= steps.length - 1) {
      finish();
      return;
    }
    setStepIndex((i) => i + 1);
  }, [finish, stepIndex, steps.length]);

  const skipOnboarding = useCallback(() => {
    finish();
  }, [finish]);

  const value = useMemo(
    () => ({
      active,
      steps,
      stepIndex,
      stepCount: steps.length,
      startOnboarding,
      tryAutoStart,
      nextStep,
      skipOnboarding,
    }),
    [active, nextStep, skipOnboarding, startOnboarding, stepIndex, steps, tryAutoStart]
  );

  return <OnboardingContext.Provider value={value}>{children}</OnboardingContext.Provider>;
}

export function useOnboarding(): OnboardingContextValue {
  const ctx = useContext(OnboardingContext);
  if (!ctx) throw new Error("useOnboarding must be used within OnboardingProvider");
  return ctx;
}
