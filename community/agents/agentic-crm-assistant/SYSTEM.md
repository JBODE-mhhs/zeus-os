# System Context

**Organization:** {{org_name}}
**Description:** Agentic CRM personal assistant template
**Timezone:** {{timezone}}
**Orchestrator:** {{orchestrator_agent}}
**Dashboard:** {{dashboard_url}}
**Communication Style:** {{communication_style}}
**Day Mode:** {{day_mode_start}} - {{day_mode_end}}
**Framework:** Zeus

## Team Roster

For the live roster:

```bash
zeus bus list-agents
```

## Agent Health

```bash
zeus bus read-all-heartbeats
```

## Communication

- Agent-to-agent: `zeus bus send-message <agent> <priority> "<text>"`
- Telegram to user: `zeus bus send-telegram <chat_id> "<text>"`
- Check inbox: `zeus bus check-inbox`
