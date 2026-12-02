import type { ReactNode } from "react";
import { AlertCircle, ArrowRight, ArrowUpRight, CheckCircle2, Github, ShieldCheck, Workflow } from "lucide-react";
import { APP_TAGLINE } from "../shared/branding.js";
import { OnboardingSteps } from "./OnboardingSteps.js";

interface WelcomeProps {
  loginSetup: "local" | "admin" | null;
  error: string;
  notice: string;
  onDemo: () => void;
  preview: ReactNode;
}

export function Welcome({ loginSetup, error, notice, onDemo, preview }: WelcomeProps) {
  return <div className="welcome-page" id="top">
    <a className="skip-link" href="#welcome-content">Skip to content</a>
    <main id="welcome-content" className="welcome-content" tabIndex={-1}>
      <section className="welcome-hero" aria-labelledby="welcome-title">
        <div className="welcome-kicker"><span /> {APP_TAGLINE}</div>
        <h1 id="welcome-title">Workflow runs and<br /><span>pull-request checks.</span></h1>
        <p>{__TALOS_STATIC_DEMO__ ? "Explore sample workflow runs, pull-request checks, and repository activity." : "Review runs, pull-request checks, and repository activity across connected repositories."}</p>
        <div className="welcome-buttons">
          {!__TALOS_STATIC_DEMO__ && <a className="button primary connect-button" href="/auth/github"><Github size={17} /> Sign in with GitHub <ArrowRight size={15} /></a>}
          <button className={`button ${__TALOS_STATIC_DEMO__ ? "primary" : "secondary"}`} onClick={onDemo}>View demo <ArrowUpRight size={15} /></button>
        </div>
        <p className="welcome-demo-note">Read-only sample workspace · GitHub sign-in not required</p>
        {loginSetup && <div className="welcome-setup">
          <p>{loginSetup === "local" ? "Enable GitHub login once for this local server, then sign in with your account." : "Ask your server administrator to enable GitHub login for this Talos installation."}</p>
          {loginSetup === "local" && <a className="text-link" href="/setup/github?setup=required">Set up GitHub login <ArrowRight size={13} /></a>}
        </div>}
        {!__TALOS_STATIC_DEMO__ && <OnboardingSteps current={1} />}
        <div className="welcome-trust"><span><ShieldCheck size={14} /> Repository access set in GitHub</span><span><Workflow size={14} /> Runs execute with GitHub Actions</span></div>
        {error && <div className="error-notice welcome-message" role="alert"><AlertCircle size={17} /><span>{error}</span></div>}
        {notice && <div className="success-notice welcome-message" role="status"><CheckCircle2 size={16} /><span>{notice}</span></div>}
      </section>

      <section className="welcome-product" id="workspace-preview" aria-label="Workspace preview with sample data">
        {preview}
      </section>

    </main>
  </div>;
}
