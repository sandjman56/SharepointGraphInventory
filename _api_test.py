import requests

key = "ObrO8izIa-O--ZPpA6PFRCuWmf5XZTMGXOcKhEKa8z4"
h = {"Content-Type": "application/json", "api-key": key}
url = "https://ai-gateway.poweredby.arcadis.com/openai/deployments/gpt-55/chat/completions"

body = {
    "messages": [
        {"role": "system", "content": "You are a helpful assistant."},
        {"role": "user",   "content": "Say hello in one sentence."}
    ],
    "max_completion_tokens": 64,
}

print("POST", url)
resp = requests.post(url, json=body, headers=h, timeout=120)
print("Status:", resp.status_code)
print("Body:", resp.text[:2000])
