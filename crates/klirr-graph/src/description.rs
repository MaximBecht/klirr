//! The flat description of a graph: the JSON contract with the editor.
//!
//! The editor flattens its lanes away and sends only the nodes on a path from an input to an
//! output, in signal order:
//!
//! ```json
//! { "nodes": [{ "id": "amp", "type": "amp", "bypass": false,
//!               "config": {}, "params": { "gain": 0.5 } }],
//!   "cables": [{ "from": { "node": "input", "port": "out" },
//!                "to": { "node": "amp", "port": "in" } }] }
//! ```
//!
//! Nothing in it is trusted: the [`crate::Patcher`] sorts and validates it again.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::spec::Config;

/// One configuration value: a string, a number or a flag.
///
/// Configuration decides a node's shape (mono or stereo, how many inputs); changing it
/// rebuilds the node's processor. Parameters, which only change its sound, are numbers.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ConfigValue {
    /// `true` / `false`.
    Bool(bool),
    /// A number.
    Number(f64),
    /// A string.
    Text(String),
}

/// One node.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NodeDescription {
    /// Unique id, chosen by the editor.
    pub id: String,
    /// Node type, a key of the node catalogue (`amp`, `delay`, ...).
    #[serde(rename = "type")]
    pub node_type: String,
    /// Whether the node is bypassed (footswitch off).
    #[serde(default)]
    pub bypass: bool,
    /// Shape of the node; see [`ConfigValue`].
    #[serde(default)]
    pub config: Config,
    /// Parameter values by name. Missing parameters keep their value (or their default, for
    /// a new node).
    #[serde(default)]
    pub params: BTreeMap<String, f64>,
}

/// One end of a cable: a port on a node.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Endpoint {
    /// Node id.
    pub node: String,
    /// Port id, e.g. `in`, `out`, `in2`, `out_a`.
    pub port: String,
}

/// A cable from an output port to an input port.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cable {
    /// The output it leaves.
    pub from: Endpoint,
    /// The input it enters.
    pub to: Endpoint,
}

/// A whole graph, flat (no lanes).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Description {
    /// The nodes, in signal order (re-sorted anyway).
    #[serde(default)]
    pub nodes: Vec<NodeDescription>,
    /// The cables.
    #[serde(default)]
    pub cables: Vec<Cable>,
}

impl Description {
    /// Parses the JSON form.
    ///
    /// # Errors
    ///
    /// If `json` is not a description.
    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(json)
    }

    /// The JSON form.
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }

    /// The node with `id`, if any.
    pub fn node(&self, id: &str) -> Option<&NodeDescription> {
        self.nodes.iter().find(|n| n.id == id)
    }

    /// Mutable access to the node with `id`, if any.
    pub fn node_mut(&mut self, id: &str) -> Option<&mut NodeDescription> {
        self.nodes.iter_mut().find(|n| n.id == id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_documented_shape() {
        let json = r#"{
            "nodes": [
                { "id": "in", "type": "input", "bypass": false,
                  "config": { "stereo": true, "name": "x", "channel": 0 }, "params": { "trim_db": 3 } },
                { "id": "o", "type": "output" }
            ],
            "cables": [{ "from": { "node": "in", "port": "out" }, "to": { "node": "o", "port": "in" } }]
        }"#;
        let d = Description::from_json(json).unwrap();
        assert_eq!(d.nodes.len(), 2);
        assert_eq!(d.nodes[0].config["stereo"], ConfigValue::Bool(true));
        assert_eq!(d.nodes[0].config["channel"], ConfigValue::Number(0.0));
        assert_eq!(d.nodes[0].config["name"], ConfigValue::Text("x".into()));
        assert_eq!(d.nodes[0].params["trim_db"], 3.0);
        assert!(!d.nodes[1].bypass);
        assert_eq!(d.cables[0].to.port, "in");
        assert_eq!(Description::from_json(&d.to_json()).unwrap(), d);
    }

    #[test]
    fn rejects_wrong_value_types() {
        assert!(
            Description::from_json(r#"{"nodes":[{"id":"a","type":"x","params":{"g":"1"}}]}"#)
                .is_err()
        );
        assert!(Description::from_json(r#"{"nodes":[{"id":1,"type":"x"}]}"#).is_err());
        assert!(Description::from_json("3").is_err());
    }
}
