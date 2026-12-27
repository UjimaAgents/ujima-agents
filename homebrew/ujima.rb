# typed: true
# frozen_string_literal: true

# Ujima Agents — Homebrew formula
#
# Usage:
#   brew tap ujimaagents/tap
#   brew install ujima
#
# This file is a template. Each GitHub release carries the finished ujima.rb.

class Ujima < Formula
  desc "Framework for building Slack-like teams of AI agents"
  homepage "https://github.com/UjimaAgents/ujima-agents"
  license "MIT"

  # generate-homebrew-formula.ts fills in the version and checksums at release.
  version "0.0.0"

  on_macos do
    on_arm do
      url "https://github.com/UjimaAgents/ujima-agents/releases/download/v#{version}/ujima-#{version}-darwin-arm64.tar.gz"
      sha256 "PLACEHOLDER_DARWIN_ARM64"
    end

    on_intel do
      url "https://github.com/UjimaAgents/ujima-agents/releases/download/v#{version}/ujima-#{version}-darwin-x64.tar.gz"
      sha256 "PLACEHOLDER_DARWIN_X64"
    end
  end

  def install
    libexec.install Dir["*"]
    bin.install_symlink libexec/"ujima"
  end

  test do
    assert_match "start", shell_output("#{bin}/ujima --help")
  end
end
