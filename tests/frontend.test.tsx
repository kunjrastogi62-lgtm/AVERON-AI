import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthView } from "../src/components/AuthView";
import { ChatWorkspace } from "../src/components/ChatWorkspace";
import { WelcomeScreen } from "../src/components/WelcomeScreen";

vi.mock("../src/lib/averonApi", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/averonApi")>(
    "../src/lib/averonApi"
  );
  return {
    ...actual,
    listConversations: vi.fn(async () => [
      {
        id: "conv-1",
        userId: "user-1",
        title: "Architecture Audit",
        model: "gemini-4-hydrogen",
        createdAt: "2026-11-28T00:00:00.000Z",
        updatedAt: "2026-11-28T00:00:00.000Z",
      },
    ]),
    listMessages: vi.fn(async () => []),
    createConversation: vi.fn(async () => ({
      id: "conv-2",
      userId: "user-1",
      title: "Explain a difficult concept.",
      model: "gemini-4-hydrogen",
      createdAt: "2026-11-28T00:00:00.000Z",
      updatedAt: "2026-11-28T00:00:00.000Z",
    })),
    saveMessage: vi.fn(async (_u, cid, role, content, status) => ({
      id: `msg-${Date.now()}-${role}`,
      conversationId: cid,
      role,
      content,
      status: status ?? "completed",
      createdAt: "2026-11-28T00:00:00.000Z",
    })),
    updateMessageContent: vi.fn(async (cid, mid, content) => ({
      id: mid,
      conversationId: cid,
      role: "user",
      content,
      status: "completed",
      createdAt: "2026-11-28T00:00:00.000Z",
    })),
    truncateMessagesFrom: vi.fn(async () => true),
    streamChatCompletion: vi.fn(async ({ onDelta }) => {
      onDelta("Quantum entanglement links particle states.");
      return { model: "gemini-4-hydrogen" };
    }),
  };
});

describe("Averon AI Frontend Components", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders WelcomeScreen branding and triggers Get Started callback", async () => {
    vi.useFakeTimers();
    const onGetStarted = vi.fn();
    const onNavigate = vi.fn();

    render(
      <WelcomeScreen
        user={null}
        onGetStarted={onGetStarted}
        onNavigate={onNavigate}
      />
    );

    expect(screen.getByText("AVERON AI")).toBeInTheDocument();
    expect(screen.getByText("Think. Create. Discover.")).toBeInTheDocument();
    expect(screen.getByText("Meet your new AI assistant.")).toBeInTheDocument();

    const btn = screen.getByRole("button", { name: /GET STARTED/i });
    fireEvent.click(btn);
    vi.advanceTimersByTime(300);
    expect(onGetStarted).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("renders AuthView with Google Sign-In, external OAuth errors, and password validation", async () => {
    const onSuccess = vi.fn();
    const onNavigate = vi.fn();

    render(
      <AuthView
        mode="preview"
        externalError="Google sign-in was cancelled before completion."
        onSuccess={onSuccess}
        onNavigate={onNavigate}
      />
    );

    expect(
      screen.getByText("Google sign-in was cancelled before completion.")
    ).toBeInTheDocument();

    const googleBtn = screen.getByRole("button", { name: /Continue with Google/i });
    fireEvent.click(googleBtn);
    await waitFor(() => {
      expect(
        screen.getByText(/Google Sign-In requires live Supabase Auth/i)
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("tab", { name: "Sign up" }));
    fireEvent.change(screen.getByLabelText("Display name"), {
      target: { value: "Test User" },
    });
    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "test@averon.ai" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "short" },
    });
    fireEvent.submit(screen.getByRole("button", { name: "Create account" }).closest("form")!);

    await waitFor(() => {
      expect(
        screen.getByText("Password must be at least 8 characters long.")
      ).toBeInTheDocument();
    });
  });

  it("renders ChatWorkspace empty prompts, sends message, streams response, and opens mobile drawer", async () => {
    render(
      <ChatWorkspace
        user={{ id: "user-1", email: "user@averon.ai", displayName: "Kunj" }}
        model="gemini-4-hydrogen"
        mode="preview"
        onUserUpdated={vi.fn()}
        onSignOut={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByText("What would you like to work on?")).toBeInTheDocument();

    // Open mobile navigation menu and await loaded conversations
    const mobileMenuBtn = screen.getByRole("button", { name: "Open navigation menu" });
    fireEvent.click(mobileMenuBtn);
    await waitFor(() => {
      expect(screen.getAllByText("Architecture Audit").length).toBeGreaterThan(0);
    });

    // Click suggested prompt and verify streamed response renders
    fireEvent.click(screen.getByRole("button", { name: "Explain a difficult concept." }));

    await waitFor(() => {
      expect(
        screen.getByText("Quantum entanglement links particle states.")
      ).toBeInTheDocument();
    });

    // Trigger Edit on user message and Save & Resend
    fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
    const editBox = screen.getByLabelText("Edit message");
    fireEvent.change(editBox, { target: { value: "Explain relativity concisely." } });
    fireEvent.click(screen.getByRole("button", { name: /Save & Resend/i }));

    await waitFor(() => {
      expect(screen.getByText("Explain relativity concisely.")).toBeInTheDocument();
    });

    // Unsupported attachment type shows clear error banner
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const badFile = new File(["binary"], "malware.exe", {
      type: "application/x-msdownload",
    });
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Unsupported file format (malware.exe)"
      );
    });
  });
});
