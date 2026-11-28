import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthView } from "../src/components/AuthView";
import { ChatWorkspace } from "../src/components/ChatWorkspace";
import { MarkdownRenderer } from "../src/components/MarkdownRenderer";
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

  it("prevents duplicate submissions, preserves partial output on Stop, and supports Retry with Request ID without duplicating user message", async () => {
    const averonApi = await import("../src/lib/averonApi");
    const streamMock = vi.mocked(averonApi.streamChatCompletion);
    const saveMock = vi.mocked(averonApi.saveMessage);
    streamMock.mockClear();
    saveMock.mockClear();

    let rejectOrResolveSecond: ((val: { model?: string }) => void) | null = null;
    streamMock.mockImplementationOnce(async ({ signal, onDelta }) => {
      onDelta("Partial stream ");
      await new Promise<void>((_, reject) => {
        signal.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
      return { model: "gemini-4-hydrogen" };
    });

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

    const textarea = screen.getByLabelText("Message Averon AI");
    fireEvent.change(textarea, { target: { value: "First turn test" } });

    const form = textarea.closest("form")!;
    // Rapid double submission should only trigger a single request
    fireEvent.submit(form);
    fireEvent.submit(form);

    await waitFor(() => {
      expect(screen.getByText("Partial stream")).toBeInTheDocument();
    });
    expect(streamMock).toHaveBeenCalledTimes(1);

    // Click Stop and verify partial output + stopped indicator are preserved
    fireEvent.click(screen.getByRole("button", { name: "Stop generation" }));
    await waitFor(() => {
      expect(screen.getByText(/Stopped/i)).toBeInTheDocument();
    });

    // Trigger Regenerate -> fails with retryable 503 + Request ID -> click Retry
    streamMock.mockImplementationOnce(async () => ({
      error: "The AI service is temporarily overloaded. Please retry shortly.",
      requestId: "req_retry_check_1",
      status: 503,
      retryable: true,
    }));

    const truncateMock = vi.mocked(averonApi.truncateMessagesFrom);
    truncateMock.mockClear();

    fireEvent.click(screen.getByRole("button", { name: /Regenerate/i }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("req_retry_check_1");
      expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
    });

    const userSavesBeforeRetry = saveMock.mock.calls.filter(
      (call) => call[2] === "user"
    ).length;

    streamMock.mockImplementationOnce(
      ({ onDelta }) =>
        new Promise((resolve) => {
          rejectOrResolveSecond = resolve;
          onDelta("Clean retry answer.");
          resolve({ model: "gemini-4-hydrogen" });
        })
    );

    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));
    await waitFor(() => {
      expect(screen.getByText("Clean retry answer.")).toBeInTheDocument();
    });
    expect(rejectOrResolveSecond).toBeTruthy();
    expect(truncateMock).toHaveBeenCalled();

    const userSavesAfterRetry = saveMock.mock.calls.filter(
      (call) => call[2] === "user"
    ).length;
    expect(userSavesAfterRetry).toBe(userSavesBeforeRetry);
  });

  it("supports Continue after mid-stream interruption without duplicating prefix or user messages", async () => {
    const averonApi = await import("../src/lib/averonApi");
    const streamMock = vi.mocked(averonApi.streamChatCompletion);
    const updateMock = vi.mocked(averonApi.updateMessageContent);
    const saveMock = vi.mocked(averonApi.saveMessage);
    streamMock.mockClear();
    updateMock.mockClear();
    saveMock.mockClear();

    streamMock.mockImplementationOnce(async ({ onDelta }) => {
      onDelta("Step 1 complete. ");
      return {
        error: "Connection interrupted. You can continue or retry.",
        requestId: "req_mid_drop_1",
        status: 502,
        category: "stream_interrupted",
        retryable: true,
        continuable: true,
        partialPreserved: true,
      };
    });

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

    const textarea = screen.getByLabelText("Message Averon AI");
    fireEvent.change(textarea, { target: { value: "Solve quadratic derivation" } });
    fireEvent.submit(textarea.closest("form")!);

    await waitFor(() => {
      expect(screen.getByText("Step 1 complete.")).toBeInTheDocument();
      expect(
        screen.getAllByRole("button", { name: /^Continue$/i }).length
      ).toBeGreaterThanOrEqual(1);
      expect(screen.getByRole("button", { name: /^Retry$/i })).toBeInTheDocument();
    });

    const userSavesBeforeContinue = saveMock.mock.calls.filter(
      (call) => call[2] === "user"
    ).length;

    streamMock.mockImplementationOnce(async ({ onDelta }) => {
      onDelta("Step 2 finished.");
      return { model: "gemini-4-hydrogen" };
    });

    const continueBtns = screen.getAllByRole("button", { name: /^Continue$/i });
    fireEvent.click(continueBtns[continueBtns.length - 1]);

    await waitFor(() => {
      expect(screen.getByText("Step 1 complete. Step 2 finished.")).toBeInTheDocument();
    });

    expect(streamMock).toHaveBeenCalledTimes(2);
    const secondCallArgs = streamMock.mock.calls[1][0];
    expect(
      secondCallArgs.messages.some(
        (m) => m.role === "assistant" && m.content.includes("Step 1 complete.")
      )
    ).toBe(true);
    expect(updateMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "Step 1 complete. Step 2 finished.",
      "completed"
    );
    const userSavesAfterContinue = saveMock.mock.calls.filter(
      (call) => call[2] === "user"
    ).length;
    expect(userSavesAfterContinue).toBe(userSavesBeforeContinue);
  });

  it("renders inline and block LaTeX math with KaTeX while leaving code blocks and links safe", () => {
    const sample = [
      "Solve $x_2$ using $\\frac{b^2-k}{a}$ and $\\cdot$ product.",
      "",
      "$$",
      "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}",
      "$$",
      "",
      "Inline code `$x_2$` stays literal.",
      "",
      "```ts",
      "const formula = '$x^2 + b*x$';",
      "```",
      "",
      "[Unsafe](javascript:alert(1))",
    ].join("\n");

    const { container } = render(<MarkdownRenderer content={sample} />);

    // KaTeX elements rendered for inline + display math
    expect(container.querySelectorAll(".katex").length).toBeGreaterThanOrEqual(4);
    expect(container.querySelectorAll(".katex-display").length).toBe(1);

    // Code block & inline code were NOT parsed as KaTeX
    const codeText = Array.from(container.querySelectorAll("code"))
      .map((el) => el.textContent)
      .join("\n");
    expect(codeText).toContain("$x_2$");
    expect(codeText).toContain("const formula = '$x^2 + b*x$';");

    // Unsafe javascript: URL was neutralized
    const unsafeAnchor = container.querySelector('a[href^="javascript:"]');
    expect(unsafeAnchor).toBeNull();
  });
});
