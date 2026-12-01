import requests
import time
import uuid
import json
from pathlib import Path

COMFYUI_URL = "http://127.0.0.1:8188"


def upload_image(image_path):
    """Upload an image to ComfyUI and return its server-side filename."""

    with open(image_path, "rb") as image_file:
        response = requests.post(
            f"{COMFYUI_URL}/upload/image",
            files={"image": image_file},
            data={"overwrite": "true"},
        )

    response.raise_for_status()
    return response.json()["name"]


def outpaint_image(
    input_path, output_path, workflow_path, image_node_id, padding_node_id, padding=40
):
    """
    Run an outpainting workflow in ComfyUI.

    workflow_path: ComfyUI workflow exported in API format.
    image_node_id: ID of the Load Image node.
    padding_node_id: ID of the Pad Image for Outpainting node.
    """

    # Load the ComfyUI API workflow
    with open(workflow_path, "r") as f:
        workflow = json.load(f)

    # Upload the original card image
    uploaded_name = upload_image(input_path)

    # Set the uploaded image in the Load Image node
    workflow[image_node_id]["inputs"]["image"] = uploaded_name

    # Configure the outpainting padding
    workflow[padding_node_id]["inputs"]["left"] = padding
    workflow[padding_node_id]["inputs"]["right"] = padding
    workflow[padding_node_id]["inputs"]["top"] = padding
    workflow[padding_node_id]["inputs"]["bottom"] = padding

    # Submit the workflow
    client_id = str(uuid.uuid4())

    response = requests.post(
        f"{COMFYUI_URL}/prompt", json={"prompt": workflow, "client_id": client_id}
    )

    response.raise_for_status()
    prompt_id = response.json()["prompt_id"]

    print(f"ComfyUI processing job: {prompt_id}")

    # Wait for generation to finish
    while True:
        history = requests.get(f"{COMFYUI_URL}/history/{prompt_id}")

        history.raise_for_status()
        history_data = history.json()

        if prompt_id in history_data:
            break

        time.sleep(1)

    # Find the generated image
    outputs = history_data[prompt_id]["outputs"]

    generated_image = None

    for node_output in outputs.values():
        if node_output.get("images"):
            generated_image = node_output["images"][0]
            break

    if generated_image is None:
        raise RuntimeError("ComfyUI completed without producing an image.")

    # Download the generated image
    image_response = requests.get(
        f"{COMFYUI_URL}/view",
        params={
            "filename": generated_image["filename"],
            "subfolder": generated_image["subfolder"],
            "type": generated_image["type"],
        },
    )

    image_response.raise_for_status()

    Path(output_path).parent.mkdir(parents=True, exist_ok=True)
    Path(output_path).write_bytes(image_response.content)

    print(f"Outpainted image saved: {output_path}")

    return output_path
