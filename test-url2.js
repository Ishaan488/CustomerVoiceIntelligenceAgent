import * as https from "https";

const url = "https://huggingface.co/datasets/McAuley-Lab/Amazon-Reviews-2023/resolve/main/raw/review_categories/Appliances.jsonl.gz";

https.get(url, (res) => {
  console.log(`Status: ${res.statusCode} ${res.statusMessage}`);
  console.log(`Location: ${res.headers.location}`);
}).on("error", console.error);
