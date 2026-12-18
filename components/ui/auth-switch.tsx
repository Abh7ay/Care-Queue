"use client";

import React, { useState, type FormEvent } from "react";
import { Mail, Lock, User } from "lucide-react";

export interface AuthSwitchProps {
  onSignIn?: (data: { email: string; password?: string }) => void | Promise<void>;
  onSignUp?: (data: { username: string; email: string; password?: string }) => void | Promise<void>;
  onGoogleSignIn?: () => void | Promise<void>;
  onModeChange?: (mode: "signin" | "signup") => void;
  isLoading?: boolean;
  errorMessage?: string;
  defaultMode?: "signin" | "signup";
  footerLinks?: Array<{ label: string; href: string }>;
}

export default function AuthSwitch({
  onSignIn,
  onSignUp,
  onGoogleSignIn,
  onModeChange,
  isLoading = false,
  errorMessage = "",
  defaultMode = "signup",
  footerLinks
}: AuthSwitchProps = {}) {
  const [isSignUp, setIsSignUp] = useState(defaultMode === "signup");
  const [signInEmail, setSignInEmail] = useState("");
  const [signInPassword, setSignInPassword] = useState("");
  const [signUpUsername, setSignUpUsername] = useState("");
  const [signUpEmail, setSignUpEmail] = useState("");
  const [signUpPassword, setSignUpPassword] = useState("");

  const switchMode = (signup: boolean) => {
    setIsSignUp(signup);
    onModeChange?.(signup ? "signup" : "signin");
  };

  const handleSignInSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (onSignIn) {
      onSignIn({ email: signInEmail, password: signInPassword });
    }
  };

  const handleSignUpSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (onSignUp) {
      onSignUp({ username: signUpUsername, email: signUpEmail, password: signUpPassword });
    }
  };

  return (
    <div className="auth-switch">
      <style>{`
        .auth-switch,
        .auth-switch * {
          box-sizing: border-box;
        }

        .auth-switch {
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
          background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
          min-height: 100vh;
          width: 100%;
          display: flex;
          justify-content: center;
          align-items: center;
          padding: 20px;
        }

        /* Dedicated scoped classes so global .container/.panel/.btn rules never bleed in */
        .auth-switch .auth-switch-card {
          position: relative;
          width: 100%;
          max-width: 900px;
          min-height: 580px;
          background: #ffffff;
          border-radius: 20px;
          box-shadow: 0 25px 50px rgba(0, 0, 0, 0.2);
          overflow: hidden;
        }

        .auth-switch .forms-container {
          position: absolute;
          width: 100%;
          height: 100%;
          top: 0;
          left: 0;
          z-index: 5;
        }

        .auth-switch .signin-signup {
          position: absolute;
          top: 50%;
          transform: translate(-50%, -50%);
          left: 75%;
          width: 50%;
          transition: 1s 0.7s ease-in-out;
          display: grid;
          grid-template-columns: 1fr;
          z-index: 5;
        }

        .auth-switch .auth-form {
          display: flex;
          align-items: center;
          justify-content: center;
          flex-direction: column;
          padding: 1.25rem 3rem;
          transition: opacity 0.25s 0.55s ease-in-out, visibility 0.25s 0.55s;
          overflow: hidden;
          grid-column: 1 / 2;
          grid-row: 1 / 2;
        }

        .auth-switch .auth-form.sign-up-form {
          opacity: 0;
          visibility: hidden;
          pointer-events: none;
          z-index: 1;
        }

        .auth-switch .auth-form.sign-in-form {
          opacity: 1;
          visibility: visible;
          pointer-events: auto;
          z-index: 2;
        }

        .auth-switch .auth-title {
          font-size: 2.1rem;
          color: #444;
          margin: 0 0 10px;
          font-weight: 700;
        }

        .auth-switch .input-field {
          max-width: 380px;
          width: 100%;
          background-color: #f0f0f0;
          margin: 8px 0;
          height: 52px;
          border-radius: 52px;
          display: grid;
          grid-template-columns: 48px 1fr;
          padding: 0 1rem 0 0.4rem;
          position: relative;
          transition: 0.3s;
        }

        .auth-switch .input-field:focus-within {
          background-color: #e8e8e8;
          box-shadow: 0 0 0 2px #667eea;
        }

        .auth-switch .input-field i {
          display: flex;
          align-items: center;
          justify-content: center;
          line-height: 52px;
          color: #666;
          transition: 0.5s;
          font-size: 1.1rem;
        }

        .auth-switch .input-field input {
          background: none;
          outline: none;
          border: none;
          line-height: 1;
          font-weight: 500;
          font-size: 0.95rem;
          color: #333;
          width: 100%;
        }

        .auth-switch .input-field input::placeholder {
          color: #999;
          font-weight: 400;
        }

        .auth-switch .auth-btn {
          width: 160px;
          background-color: #667eea;
          border: none;
          outline: none;
          height: 46px;
          border-radius: 46px;
          color: #fff;
          text-transform: uppercase;
          font-weight: 600;
          margin: 12px 0 8px;
          cursor: pointer;
          transition: 0.3s;
          font-size: 0.88rem;
        }

        .auth-switch .auth-btn:hover:not(:disabled) {
          background-color: #5568d3;
          transform: translateY(-2px);
          box-shadow: 0 5px 15px rgba(102, 126, 234, 0.4);
        }

        .auth-switch .auth-btn:disabled {
          opacity: 0.6;
          cursor: not-allowed;
          transform: none;
          box-shadow: none;
        }

        .auth-switch .panels-container {
          position: absolute;
          height: 100%;
          width: 100%;
          top: 0;
          left: 0;
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          pointer-events: none;
          z-index: 6;
        }

        .auth-switch .auth-panel {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          text-align: center;
          background: transparent;
          border: none;
          z-index: 7;
        }

        .auth-switch .left-panel {
          pointer-events: all;
          padding: 3rem 14% 2rem 10%;
        }

        .auth-switch .right-panel {
          pointer-events: none;
          padding: 3rem 10% 2rem 14%;
        }

        .auth-switch .auth-panel .auth-panel-content {
          color: #fff;
          transition: transform 0.9s ease-in-out, opacity 0.6s ease-in-out;
          transition-delay: 0.45s;
        }

        .auth-switch .auth-panel h3 {
          font-weight: 700;
          line-height: 1.2;
          font-size: 1.5rem;
          margin: 0 0 10px;
          color: #fff;
        }

        .auth-switch .auth-panel p {
          font-size: 0.95rem;
          padding: 0.4rem 0 1rem;
          margin: 0;
          color: rgba(255, 255, 255, 0.92);
          line-height: 1.5;
        }

        .auth-switch .auth-btn.transparent {
          margin: 0;
          background: none;
          border: 2px solid #fff;
          width: 136px;
          height: 41px;
          font-weight: 600;
          font-size: 0.8rem;
          color: #fff;
        }

        .auth-switch .auth-btn.transparent:hover {
          background: rgba(255, 255, 255, 0.14);
          transform: translateY(-2px);
          box-shadow: none;
        }

        .auth-switch .right-panel .auth-panel-content {
          transform: translateX(800px);
          opacity: 0;
        }

        .auth-switch .auth-switch-card.sign-up-mode::before {
          transform: translate(100%, -50%);
          right: 52%;
        }

        .auth-switch .auth-switch-card.sign-up-mode .left-panel .auth-panel-content {
          transform: translateX(-800px);
          opacity: 0;
        }

        .auth-switch .auth-switch-card.sign-up-mode .signin-signup {
          left: 25%;
        }

        .auth-switch .auth-switch-card.sign-up-mode .auth-form.sign-up-form {
          opacity: 1;
          visibility: visible;
          pointer-events: auto;
          z-index: 2;
        }

        .auth-switch .auth-switch-card.sign-up-mode .auth-form.sign-in-form {
          opacity: 0;
          visibility: hidden;
          pointer-events: none;
          z-index: 1;
        }

        .auth-switch .auth-switch-card.sign-up-mode .right-panel .auth-panel-content {
          transform: translateX(0%);
          opacity: 1;
        }

        .auth-switch .auth-switch-card.sign-up-mode .left-panel {
          pointer-events: none;
        }

        .auth-switch .auth-switch-card.sign-up-mode .right-panel {
          pointer-events: all;
        }

        .auth-switch .auth-switch-card::before {
          content: "";
          position: absolute;
          height: 2000px;
          width: 2000px;
          top: -10%;
          right: 48%;
          transform: translateY(-50%);
          background: linear-gradient(-45deg, #667eea 0%, #764ba2 100%);
          transition: 1.5s ease-in-out;
          border-radius: 50%;
          pointer-events: none;
          z-index: 4;
        }

        .auth-switch .social-text {
          padding: 0.5rem 0;
          margin: 4px 0 0;
          font-size: 0.9rem;
          color: #666;
        }

        .auth-switch .social-media {
          display: flex;
          justify-content: center;
          gap: 15px;
          margin-top: 4px;
        }

        .auth-switch .social-icon {
          height: 44px;
          width: 44px;
          display: flex;
          justify-content: center;
          align-items: center;
          border: 1px solid #ddd;
          border-radius: 50%;
          color: #667eea;
          font-size: 1.2rem;
          transition: 0.3s;
          cursor: pointer;
          background: #fff;
        }

        .auth-switch .social-icon:hover:not(:disabled) {
          border-color: #764ba2;
          transform: translateY(-3px);
          box-shadow: 0 5px 15px rgba(0, 0, 0, 0.1);
        }

        .auth-switch .social-icon:disabled {
          opacity: 0.55;
          cursor: not-allowed;
        }

        .auth-switch .auth-error {
          color: #c53030;
          background: #fff5f5;
          border: 1px solid #feb2b2;
          border-radius: 10px;
          padding: 8px 12px;
          font-size: 0.84rem;
          margin: 0 0 8px;
          text-align: center;
          font-weight: 500;
          max-width: 380px;
          width: 100%;
        }

        .auth-switch .auth-inline-toggle {
          margin-top: 10px;
          font-size: 0.85rem;
          color: #666;
        }

        .auth-switch .auth-inline-toggle button {
          background: none;
          border: none;
          color: #5568d3;
          font-weight: 600;
          cursor: pointer;
          padding: 0 4px;
          text-decoration: underline;
        }

        .auth-switch .auth-footer-links {
          display: flex;
          flex-wrap: wrap;
          justify-content: center;
          gap: 12px;
          margin-top: 12px;
          font-size: 0.78rem;
          color: #718096;
        }

        .auth-switch .auth-footer-links a {
          color: #5568d3;
          text-decoration: none;
          font-weight: 600;
        }

        .auth-switch .auth-footer-links a:hover {
          text-decoration: underline;
        }

        @media (max-width: 870px) {
          .auth-switch .auth-switch-card {
            min-height: 760px;
            height: auto;
            display: flex;
            flex-direction: column;
          }
          .auth-switch .forms-container {
            position: relative;
            height: auto;
            order: 2;
            padding: 1.5rem 0 2rem;
          }
          .auth-switch .signin-signup {
            position: relative;
            width: 100%;
            top: auto;
            left: auto;
            transform: none;
            transition: none;
          }
          .auth-switch .auth-switch-card.sign-up-mode .signin-signup {
            left: auto;
          }
          .auth-switch .panels-container {
            position: relative;
            order: 1;
            height: auto;
            grid-template-columns: 1fr;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            padding: 1.5rem 1.25rem;
          }
          .auth-switch .auth-switch-card::before {
            display: none;
          }
          .auth-switch .auth-panel {
            padding: 0;
          }
          .auth-switch .auth-panel .auth-panel-content,
          .auth-switch .right-panel .auth-panel-content,
          .auth-switch .auth-switch-card.sign-up-mode .left-panel .auth-panel-content {
            transform: none;
            transition: none;
          }
          .auth-switch .auth-switch-card:not(.sign-up-mode) .right-panel,
          .auth-switch .auth-switch-card.sign-up-mode .left-panel {
            display: none;
          }
          .auth-switch .auth-form {
            padding: 0.5rem 1.5rem;
          }
        }
      `}</style>

      <div className={isSignUp ? "auth-switch-card sign-up-mode" : "auth-switch-card"}>
        <div className="forms-container">
          <div className="signin-signup">
            <form className="auth-form sign-in-form" onSubmit={handleSignInSubmit}>
              <h2 className="auth-title">Sign in</h2>
              {!isSignUp && errorMessage && <p className="auth-error">{errorMessage}</p>}
              <div className="input-field">
                <i><Mail size={18} /></i>
                <input
                  type="email"
                  placeholder="Email"
                  autoComplete="email"
                  required
                  value={signInEmail}
                  onChange={e => setSignInEmail(e.target.value)}
                />
              </div>
              <div className="input-field">
                <i><Lock size={18} /></i>
                <input
                  type="password"
                  placeholder="Password"
                  autoComplete="current-password"
                  required
                  value={signInPassword}
                  onChange={e => setSignInPassword(e.target.value)}
                />
              </div>
              <button
                type="submit"
                disabled={isLoading}
                className="auth-btn solid"
              >
                {isLoading ? "Signing in..." : "Login"}
              </button>
              {onGoogleSignIn && (
                <>
                  <p className="social-text">Or continue with Google</p>
                  <div className="social-media">
                    <SocialIcons onGoogleSignIn={onGoogleSignIn} disabled={isLoading} />
                  </div>
                </>
              )}
              <div className="auth-inline-toggle">
                New here?
                <button type="button" onClick={() => switchMode(true)}>
                  Create account
                </button>
              </div>
              {footerLinks && footerLinks.length > 0 && (
                <div className="auth-footer-links">
                  {footerLinks.map(link => (
                    <a key={link.href} href={link.href}>{link.label}</a>
                  ))}
                </div>
              )}
            </form>

            <form className="auth-form sign-up-form" onSubmit={handleSignUpSubmit}>
              <h2 className="auth-title">Sign up</h2>
              {isSignUp && errorMessage && <p className="auth-error">{errorMessage}</p>}
              <div className="input-field">
                <i><User size={18} /></i>
                <input
                  type="text"
                  placeholder="Full name"
                  autoComplete="name"
                  required
                  value={signUpUsername}
                  onChange={e => setSignUpUsername(e.target.value)}
                />
              </div>
              <div className="input-field">
                <i><Mail size={18} /></i>
                <input
                  type="email"
                  placeholder="Email"
                  autoComplete="email"
                  required
                  value={signUpEmail}
                  onChange={e => setSignUpEmail(e.target.value)}
                />
              </div>
              <div className="input-field">
                <i><Lock size={18} /></i>
                <input
                  type="password"
                  placeholder="Password (min 6 chars)"
                  autoComplete="new-password"
                  minLength={6}
                  required
                  value={signUpPassword}
                  onChange={e => setSignUpPassword(e.target.value)}
                />
              </div>
              <button
                type="submit"
                disabled={isLoading}
                className="auth-btn"
              >
                {isLoading ? "Signing up..." : "Sign up"}
              </button>
              {onGoogleSignIn && (
                <>
                  <p className="social-text">Or continue with Google</p>
                  <div className="social-media">
                    <SocialIcons onGoogleSignIn={onGoogleSignIn} disabled={isLoading} />
                  </div>
                </>
              )}
              <div className="auth-inline-toggle">
                Already have an account?
                <button type="button" onClick={() => switchMode(false)}>
                  Sign in
                </button>
              </div>
              {footerLinks && footerLinks.length > 0 && (
                <div className="auth-footer-links">
                  {footerLinks.map(link => (
                    <a key={link.href} href={link.href}>{link.label}</a>
                  ))}
                </div>
              )}
            </form>
          </div>
        </div>

        <div className="panels-container">
          <div className="auth-panel left-panel">
            <div className="auth-panel-content">
              <h3>New here?</h3>
              <p>
                Join CareQueue today to manage appointments, live tokens, and clinical queues seamlessly!
              </p>
              <button
                type="button"
                className="auth-btn transparent"
                onClick={() => switchMode(true)}
              >
                Sign up
              </button>
            </div>
          </div>

          <div className="auth-panel right-panel">
            <div className="auth-panel-content">
              <h3>One of us?</h3>
              <p>Welcome back! Sign in to continue your journey with CareQueue.</p>
              <button
                type="button"
                className="auth-btn transparent"
                onClick={() => switchMode(false)}
              >
                Sign in
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function SocialIcons({ onGoogleSignIn, disabled }: { onGoogleSignIn?: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onGoogleSignIn}
      disabled={disabled}
      className="social-icon"
      aria-label="Continue with Google"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="currentColor"
      >
        <path
          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
          fill="#4285F4"
        />
        <path
          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
          fill="#34A853"
        />
        <path
          d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
          fill="#FBBC05"
        />
        <path
          d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
          fill="#EA4335"
        />
      </svg>
    </button>
  );
}
