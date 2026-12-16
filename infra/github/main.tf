terraform {
  required_providers {
    github = {
      source  = "integrations/github"
      version = "6.13.0"
    }
  }
}

provider "github" {
  owner = "oorabona"
}

resource "github_repository_ruleset" "checked_main" {
  name        = "Checked main"
  repository  = "vitest-monocart-coverage"
  target      = "branch"
  enforcement = "active"

  conditions {
    ref_name {
      include = ["refs/heads/main"]
      exclude = []
    }
  }

  rules {
    deletion         = true
    non_fast_forward = true

    required_status_checks {
      strict_required_status_checks_policy = true

      dynamic "required_check" {
        for_each = toset([
          "Build",
          "Dependency Age",
          "Validate (Lint, Test)",
          "Validate packed coverage on Vitest 5",
        ])

        content {
          context        = required_check.value
          integration_id = 15368
        }
      }
    }
  }
}
