import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import { api, errorText, queryClient, type Outputs } from "../lib/api.ts";
import { Logo } from "../ui/kit.tsx";

type Status = Outputs["auth"]["status"];
const refresh = () => queryClient.invalidateQueries({ queryKey: api.auth.status.queryKey() });

function Frame({ title, intro, error, children }: { title: string; intro?: ReactNode; error?: string | null; children?: ReactNode }) {
  useEffect(() => void (document.title = `${title} | Mindframe`), [title]);
  return (
    <div className="gate">
      <main className="frame">
        <div className="brand"><Logo size={30} />Mindframe</div>
        <h1>{title}</h1>
        {intro && <p>{intro}</p>}
        {error && (
          <div className="error" role="alert" style={{ marginBottom: 18 }}>
            {error}
          </div>
        )}
        {children}
      </main>
    </div>
  );
}

function Field({ label, hint, ...props }: { label: string; hint?: string } & React.ComponentProps<"input">) {
  return (
    <label className="field">
      <span>{label}</span>
      <input className="input" required {...props} />
      {hint && <small>{hint}</small>}
    </label>
  );
}

const values = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
};

/** Leaves the app, so this is a link and not a route. */
function OidcButton({ status, returnTo, primary }: { status: Status; returnTo: string; primary?: boolean }) {
  if (!status.oidc) return null;
  return (
    <a className={`button wide ${primary ? "primary" : ""}`} href={`/auth/oidc?returnTo=${encodeURIComponent(returnTo)}`}>
      Continue with {status.oidc.name}
    </a>
  );
}

export function Setup({ status }: { status: Status }) {
  const setup = useMutation(api.auth.setup.mutationOptions({ meta: { quiet: true }, onSuccess: refresh }));
  if (!status.passwordLogin) {
    return (
      <Frame title="Set up Mindframe" intro="Whoever signs in first becomes the administrator of this workspace.">
        <OidcButton status={status} returnTo="/" primary />
      </Frame>
    );
  }
  return (
    <Frame title="Set up Mindframe" intro="Name the workspace and create the first account. It will be the administrator." error={setup.error && errorText(setup.error)}>
      <form
        onSubmit={(event) => {
          const { workspaceName, name, email, password } = values(event);
          setup.mutate({ workspaceName: workspaceName!, name: name!, email: email!, password: password! });
        }}
      >
        <Field label="Workspace name" name="workspaceName" placeholder="Acme" autoFocus maxLength={100} />
        <Field label="Your name" name="name" autoComplete="name" maxLength={100} />
        <Field label="Email" name="email" type="email" autoComplete="email" />
        <Field label="Password" name="password" type="password" autoComplete="new-password" minLength={10} hint="At least 10 characters." />
        <button className="button primary wide" disabled={setup.isPending}>
          Create workspace
        </button>
      </form>
      {status.oidc && (
        <>
          <div className="or">or</div>
          <OidcButton status={status} returnTo="/" />
        </>
      )}
    </Frame>
  );
}

export function Login({ status }: { status: Status }) {
  const [params] = useSearchParams();
  const returnTo = params.get("returnTo") ?? "/";
  const login = useMutation(api.auth.login.mutationOptions({ meta: { quiet: true }, onSuccess: refresh }));
  const error = login.error ? errorText(login.error) : params.get("error");
  if (status.user) return <Navigate to={/^\/(?!\/)/.test(returnTo) ? returnTo : "/"} replace />;
  return (
    <Frame title={`Sign in to ${status.workspace?.name ?? "Mindframe"}`} error={error}>
      <OidcButton status={status} returnTo={returnTo} primary={!status.passwordLogin} />
      {status.oidc && status.passwordLogin && <div className="or">or</div>}
      {status.passwordLogin && (
        <>
          <form
            onSubmit={(event) => {
              const { email, password } = values(event);
              login.mutate({ email: email!, password: password! });
            }}
          >
            <Field label="Email" name="email" type="email" autoComplete="username" autoFocus />
            <Field label="Password" name="password" type="password" autoComplete="current-password" />
            <button className="button primary wide" disabled={login.isPending}>
              Sign in
            </button>
          </form>
          <p className="below">
            <Link to="/forgot">Forgot your password?</Link>
            {status.workspace?.openSignup && (
              <>
                {" "}
                New here? <Link to="/signup">Create an account</Link>
              </>
            )}
          </p>
        </>
      )}
    </Frame>
  );
}

export function Signup({ status }: { status: Status }) {
  const signup = useMutation(api.auth.signup.mutationOptions({ meta: { quiet: true }, onSuccess: refresh }));
  if (status.user) return <Navigate to="/" replace />;
  if (!status.workspace?.openSignup || !status.passwordLogin) return <Navigate to="/login" replace />;
  return (
    <Frame title={`Join ${status.workspace.name}`} error={signup.error && errorText(signup.error)}>
      <form
        onSubmit={(event) => {
          const { name, email, password } = values(event);
          signup.mutate({ name: name!, email: email!, password: password! });
        }}
      >
        <Field label="Your name" name="name" autoComplete="name" autoFocus maxLength={100} />
        <Field label="Email" name="email" type="email" autoComplete="email" />
        <Field label="Password" name="password" type="password" autoComplete="new-password" minLength={10} hint="At least 10 characters." />
        <button className="button primary wide" disabled={signup.isPending}>
          Create account
        </button>
      </form>
      <p className="below">
        Already have an account? <Link to="/login">Sign in</Link>
      </p>
    </Frame>
  );
}

export function Invitation({ status }: { status: Status }) {
  const token = useParams().token!;
  const invitation = useQuery(api.auth.invitation.queryOptions({ token }));
  const accept = useMutation(api.auth.acceptInvitation.mutationOptions({ meta: { quiet: true }, onSuccess: refresh }));
  if (accept.isSuccess && status.user) return <Navigate to="/" replace />;
  if (invitation.isPending) return null;
  if (!invitation.data) {
    return (
      <Frame title="This invitation has expired" intro="It was already used, withdrawn or is older than 14 days. Ask for a new one.">
        <Link className="button wide" to="/login">
          Go to sign-in
        </Link>
      </Frame>
    );
  }
  const { email, invitedBy } = invitation.data;
  return (
    <Frame
      title={`Join ${status.workspace?.name ?? "Mindframe"}`}
      intro={`${invitedBy ? `${invitedBy} invited you` : "You were invited"} as ${email}.`}
      error={accept.error && errorText(accept.error)}
    >
      <OidcButton status={status} returnTo="/" primary={!status.passwordLogin} />
      {status.oidc && status.passwordLogin && <div className="or">or</div>}
      {status.passwordLogin && (
        <form
          onSubmit={(event) => {
            const { name, password } = values(event);
            accept.mutate({ token, name: name!, password: password! });
          }}
        >
          <input type="hidden" name="username" autoComplete="username" value={email} readOnly />
          <Field label="Your name" name="name" autoComplete="name" autoFocus maxLength={100} />
          <Field label="Password" name="password" type="password" autoComplete="new-password" minLength={10} hint="At least 10 characters." />
          <button className="button primary wide" disabled={accept.isPending}>
            Join workspace
          </button>
        </form>
      )}
    </Frame>
  );
}

export function Forgot({ status }: { status: Status }) {
  const request = useMutation(api.auth.requestReset.mutationOptions({ meta: { quiet: true } }));
  const back = (
    <p className="below">
      <Link to="/login">Back to sign-in</Link>
    </p>
  );
  if (!status.canEmail) {
    return (
      <Frame title="Reset your password" intro="This server cannot send email. Ask an administrator for a reset link; they can create one under Workspace settings, Members.">
        {back}
      </Frame>
    );
  }
  if (request.isSuccess) {
    return (
      <Frame title="Check your inbox" intro="If there is an account with that address, a link to choose a new password is on its way. It expires in 24 hours.">
        {back}
      </Frame>
    );
  }
  return (
    <Frame title="Reset your password" intro="Enter your email address to get a link for choosing a new one." error={request.error && errorText(request.error)}>
      <form onSubmit={(event) => request.mutate({ email: values(event).email! })}>
        <Field label="Email" name="email" type="email" autoComplete="email" autoFocus />
        <button className="button primary wide" disabled={request.isPending}>
          Send link
        </button>
      </form>
      {back}
    </Frame>
  );
}

export function Reset({ status }: { status: Status }) {
  const token = useParams().token!;
  const [done, setDone] = useState(false);
  const reset = useMutation(
    api.auth.resetPassword.mutationOptions({
      meta: { quiet: true },
      onSuccess: async () => {
        await refresh();
        setDone(true);
      },
    }),
  );
  if (done && status.user) return <Navigate to="/" replace />;
  return (
    <Frame title="Choose a new password" intro="You will be signed out everywhere else." error={reset.error && errorText(reset.error)}>
      <form onSubmit={(event) => reset.mutate({ token, password: values(event).password! })}>
        <Field label="New password" name="password" type="password" autoComplete="new-password" minLength={10} hint="At least 10 characters." autoFocus />
        <button className="button primary wide" disabled={reset.isPending}>
          Save password
        </button>
      </form>
    </Frame>
  );
}
