//go:build !linux || !amd64

package main

import "github.com/gin-gonic/gin"

func superviseExecutions() {}

func runReleaseBroker() error {
	return errUnconfirmed
}

func installedTaskChannel() gin.HandlerFunc {
	return func(c *gin.Context) { c.Status(503) }
}

func installedExecution() gin.HandlerFunc {
	return func(c *gin.Context) { c.Status(503) }
}
